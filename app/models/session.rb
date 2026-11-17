class Session < ApplicationRecord
  KINDS = %w[browser device extension].freeze
  BROWSER_LIFETIME = 30.days
  # A token that carries collection keys: aqm_<session id>.<secret>. The
  # server keeps only a digest of the secret.
  KEY_TOKEN = /\Aaqm_(\h{8}-\h{4}-\h{4}-\h{4}-\h{12})\.([A-Za-z0-9_-]{43})\z/
  KEY_TOKEN_LIFETIME = 365.days
  KEY_TOKEN_SCOPES = %w[read:extensions write:extensions read:notes write:notes read:calendar write:calendar].freeze
  # The only API controllers a key-carrying token reaches, besides /mcp.
  KEY_TOKEN_CONTROLLERS = %w[api/v1/extension_records api/v1/pages api/v1/calendar_events].freeze

  belongs_to :identity
  # Set on scoped tokens: they work in that workspace only.
  belongs_to :account, optional: true
  # The account key that signed a key token's public key, so a device
  # re-keying a collection can tell the token from one the server added.
  belongs_to :token_signer, class_name: "IdentityKey", optional: true
  # The web app's device token belongs to the browser session that loaded
  # it, so it expires and is revoked with that session.
  belongs_to :browser_session, class_name: "Session", optional: true
  has_one :web_app_token, class_name: "Session", foreign_key: :browser_session_id, inverse_of: :browser_session
  has_many :collection_keys, dependent: :delete_all
  has_secure_token length: 36
  # Deterministic so a request's token still finds its row; a database dump
  # alone does not give working tokens.
  encrypts :token, deterministic: true

  self.filter_attributes += %i[token secret_digest encrypted_private_key]

  validates :kind, inclusion: { in: KINDS }
  validate :scopes_are_known
  validate :key_token_is_complete, if: :key_token?
  # Tokens from before certificates stay valid until they expire.
  validate :key_token_is_certified, if: -> { key_token? && new_record? }
  validate :public_key_is_valid, if: -> { public_key.present? && !key_token? }

  before_create :set_request_details

  scope :devices, -> { where(kind: "device") }

  # The collection keys this request may use; set only on a session resumed
  # from a key-carrying token, and only for that request.
  attr_reader :key_ring

  def self.key_token?(token)
    token.to_s.start_with?("aqm_")
  end

  def self.resume(token)
    return if token.blank?
    return resume_key_token(token) if key_token?(token)
    session = find_by(token: token) or return
    # A key-carrying session answers only to its aqm_ token.
    return if session.key_token? || session.expired?
    session.mark_used
    session
  end

  def self.resume_key_token(token)
    match = KEY_TOKEN.match(token.to_s) or return
    id, encoded = match.captures
    session = find_by(id: id) or return
    return unless session.key_token? && !session.expired?
    # The pattern admits a last character whose spare bits are set, which
    # strict decoding refuses.
    secret = begin
      CollectionCrypto.decode(encoded)
    rescue ArgumentError
      return
    end
    return unless ActiveSupport::SecurityUtils.secure_compare(CollectionCrypto.digest(secret), session.secret_digest)
    session.instance_variable_set(:@key_ring, KeyRing.new(session, secret))
    session.mark_used
    session
  end

  def key_token?
    secret_digest.present?
  end

  def expired?
    return true if expires_at && expires_at <= Time.current
    kind == "browser" && created_at < BROWSER_LIFETIME.ago
  end

  def mark_used
    ip = Current.ip_address
    return if last_used_at && last_used_at > 10.minutes.ago && last_used_ip == ip
    update_columns(last_used_at: Time.current, last_used_ip: ip)
  end

  # The aqm_ token for a key-carrying session, given the secret its creator
  # kept.
  def key_token(encoded_secret)
    "aqm_#{id}.#{encoded_secret}"
  end

  # A token without a scope list has every scope.
  def full?
    scopes.nil?
  end

  def allows?(scope)
    full? || scopes.include?(scope)
  end

  def allows_all?(required)
    required.all? { allows?(_1) }
  end

  def allows_any?(candidates)
    candidates.any? { allows?(_1) }
  end

  def scope_list
    scopes || ApiScope::ALL
  end

  # The workspace a request made with this token works in: the one it is
  # bound to, else the one asked for, else the user's first. Raises
  # RecordNotFound for a workspace the token cannot reach.
  def workspace_for(user, requested_id)
    if account_id
      raise ActiveRecord::RecordNotFound if requested_id.present? && requested_id != account_id
      user.accounts.find(account_id)
    elsif requested_id.present?
      user.accounts.find(requested_id)
    else
      user.accounts.order(:created_at).first
    end
  end

  private

  def scopes_are_known
    return if scopes.nil? || ApiScope.valid?(scopes)
    errors.add(:scopes, "must be from #{ApiScope::ALL.join(', ')}")
  end

  def key_token_is_complete
    errors.add(:secret_digest, "must be a SHA-256 hex digest") unless secret_digest.match?(/\A\h{64}\z/)
    unless scopes.present? && scopes.any? { _1.start_with?("read:") } && (scopes - KEY_TOKEN_SCOPES).empty?
      errors.add(:scopes, "must be from #{KEY_TOKEN_SCOPES.join(', ')}, with at least one read scope, for a token that carries keys")
    end
    errors.add(:kind, "must be device for a token that carries keys") unless kind == "device"
    errors.add(:public_key, "is not a P-256 public key") unless CollectionCrypto.public_key?(public_key)
    errors.add(:encrypted_private_key, "is not an encrypted value") unless CollectionCrypto.well_formed?(encrypted_private_key)
    if expires_at.nil?
      errors.add(:expires_at, "is required for a token that carries keys")
    # A day of slack for the device's clock.
    elsif expires_at <= Time.current || expires_at > (KEY_TOKEN_LIFETIME + 1.day).from_now
      errors.add(:expires_at, "must be within the next #{KEY_TOKEN_LIFETIME.in_days.to_i} days")
    end
  end

  def key_token_is_certified
    unless token_signer && token_signer.identity_id == identity_id && token_signer.retired_at.nil? &&
        token_signer.signed?(token_certificate, CollectionCrypto.key_token_message(account_id: account_id, public_key: public_key))
      errors.add(:token_certificate, "does not verify with your account key")
    end
  end

  def public_key_is_valid
    errors.add(:public_key, "is not a P-256 public key") unless CollectionCrypto.public_key?(public_key)
    errors.add(:public_key, "cannot change once set") if public_key_changed? && public_key_was.present?
  end

  def set_request_details
    self.user_agent ||= Current.user_agent
    self.ip_address ||= Current.ip_address
  end
end
