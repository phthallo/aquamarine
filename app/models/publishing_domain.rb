# A host the workspace serves its published pages on. It is verified by a
# TXT record at `_aquamarine.<host>` holding `token`; until then nothing is
# served on it.
class PublishingDomain < ApplicationRecord
  include AccountScoped

  STATUSES = %w[pending verified failed].freeze
  HOST = /\A(?=.{4,253}\z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\z/
  # Checks run every 10 minutes for a day, then hourly up to a week.
  FAST_CHECKS_FOR = 24.hours
  CHECKS_FOR = 7.days

  has_many :publications, foreign_key: :domain_id, inverse_of: :domain, dependent: nil

  normalizes :host, with: ->(host) { host.to_s.strip.downcase.delete_suffix(".") }

  validates :host, format: { with: HOST, message: "is not a domain name" }
  validates :host, uniqueness: { scope: :account_id, message: "is already added" }
  validates :status, inclusion: { in: STATUSES }
  validate :not_the_app_host

  before_validation -> { self.token ||= "aquamarine-verify=#{SecureRandom.alphanumeric(32)}" }, on: :create
  after_create_commit -> { CheckPublishingDomainJob.perform_later(self) }

  scope :verified, -> { where(status: "verified") }

  # Routing constraint: requests for a verified host go to its pages.
  def self.matches?(request)
    request.host != Aquamarine.host && verified.exists?(host: request.host)
  end

  def self.txt_records(name)
    Resolv::DNS.open do |dns|
      dns.timeouts = 3
      dns.getresources(name, Resolv::DNS::Resource::IN::TXT).flat_map(&:strings)
    end
  rescue Resolv::ResolvError, SocketError, IOError, SystemCallError
    []
  end

  def record_name
    "_aquamarine.#{host}"
  end

  def verified?
    status == "verified"
  end

  # Looks the TXT record up now. Returns whether more checks should follow.
  def check!
    return false if verified?
    found = PublishingDomain.txt_records(record_name)
    now = Time.current
    if found.include?(token)
      if PublishingDomain.verified.where.not(id: id).exists?(host: host)
        update!(status: "failed", failure: "Another workspace already uses this domain.", checked_at: now)
        return false
      end
      update!(status: "verified", failure: nil, verified_at: now, checked_at: now)
      return false
    end
    giving_up = created_at < CHECKS_FOR.ago
    failure = found.empty? ? "No TXT record found at #{record_name}." : "#{record_name} has #{found.map(&:inspect).join(', ')}, not the token."
    update!(status: found.empty? && !giving_up ? "pending" : "failed", failure: failure, checked_at: now)
    !giving_up
  rescue ActiveRecord::RecordNotUnique
    update_columns(status: "failed", failure: "Another workspace already uses this domain.", checked_at: Time.current)
    false
  end

  def next_check_in
    created_at > FAST_CHECKS_FOR.ago ? 10.minutes : 1.hour
  end

  # Moves this domain's pages to the main address and deletes the domain.
  # Live pages on it need `confirmed`. Returns the moved publications.
  def remove!(confirmed)
    moved = publications.to_a
    live = moved.select(&:live?)
    raise Publication::ConfirmationNeeded.new(live, action: "moves") if live.any? && !ActiveModel::Type::Boolean.new.cast(confirmed)
    transaction do
      moved.each(&:move_to_main_host!)
      # Whoever verifies the host next decides what its addresses show. A
      # pending copy of a host another workspace verified owns none of them.
      PublishedSlug.where(host: host).delete_all if verified?
      destroy!
    end
    moved
  end

  private

  def not_the_app_host
    return if host.blank?
    errors.add(:host, "is this app's own address") if host == Aquamarine.host || host.end_with?(".#{Aquamarine.host}")
  end
end
