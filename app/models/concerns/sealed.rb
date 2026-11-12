# Text fields a device may encrypt end to end under the key of a built-in
# collection: the workspace's `aquamarine` install lists it in
# `encrypted_collections` once a desktop turns encryption on. In a sealed
# row the fields' columns hold blanks and `ciphertext` holds the fields as
# JSON, bound to the row like an extension record (CollectionCrypto.record_aad).
#
# A request whose key ring holds the key sees the fields as plain attributes
# and saves them sealed again. Any other request sees blanks, and changing a
# field raises ExtensionRecord::Locked so plain text never lands in their place.
module Sealed
  extend ActiveSupport::Concern

  CORE = "aquamarine"
  MAX_CIPHERTEXT_BYTES = 8.megabytes

  included do
    class_attribute :sealed_collection
    class_attribute :sealed_fields, default: []

    after_initialize :open_sealed, if: -> { has_attribute?(:ciphertext) && ciphertext.present? }
    before_validation :require_key_for_sealed_change
    validate :ciphertext_is_acceptable, if: :client_sealed?
    before_save :seal_fields
    before_save :match_current_key, if: -> { ciphertext_changed? || key_version_changed? || sealed_field_changed? }
    after_save :show_opened_fields
  end

  class_methods do
    def seals(collection, *fields)
      self.sealed_collection = collection.to_s
      self.sealed_fields = fields.map(&:to_s)
    end
  end

  # Whether this request can read the sealed fields.
  def readable?
    ciphertext.blank? || @opened == true
  end

  def sealed?
    ciphertext.present?
  end

  # Fields a device encrypted itself. The plain columns go blank.
  def assign_ciphertext(value, version)
    @client_sealed = true
    sealed_fields.each { write_attribute(_1, "") }
    self.ciphertext = value.to_s
    self.key_version = version.to_i
  end

  def client_sealed?
    @client_sealed == true
  end

  # Whether new and changed rows are kept sealed. A subclass narrows it, as
  # calendar events from Google stay plain.
  def sealable?
    true
  end

  def sealing?
    sealable? && !core_key_version.nil?
  end

  def sealed_aad(version = key_version)
    CollectionCrypto.record_aad(account_id: account_id, extension_id: CORE, collection: sealed_collection, record_id: id, key_version: version)
  end

  private

  def core_key_version
    account&.core_install&.key_version(sealed_collection)
  end

  def sealed_key(version)
    version && Current.key_ring&.key_for(CORE, sealed_collection, version)
  end

  def locked_message
    "#{sealed_collection.tr('_', ' ')} are end-to-end encrypted, and this request does not carry their key"
  end

  def sealed_field_changed?
    sealed_fields.any? { attribute_changed?(_1) }
  end

  def open_sealed
    key = sealed_key(key_version)
    @opened = false
    return unless key
    values = JSON.parse(CollectionCrypto.decrypt(key, ciphertext, sealed_aad))
    # A row sealed before a field joined the sealed ones keeps that field
    # in its plain column until the collection moves to a new key.
    sealed_fields.each do |field|
      next unless values.key?(field)
      write_attribute(field, values[field].to_s)
      clear_attribute_change(field)
    end
    @opened = true
  # A row that does not open stays locked rather than failing every list it is in.
  rescue CollectionCrypto::Error, JSON::ParserError
    @opened = false
  end

  # Changing a sealed field of a row this request cannot read would replace
  # its ciphertext with plain text, and sealing a new row needs the key.
  def require_key_for_sealed_change
    return if client_sealed? || !sealed_field_changed?
    return unless sealed? || sealing?
    raise ExtensionRecord::Locked, locked_message unless sealed_key(core_key_version)
  end

  def ciphertext_is_acceptable
    current = core_key_version
    return errors.add(:ciphertext, "is only for end-to-end encrypted #{sealed_collection.tr('_', ' ')}") unless sealable? && current
    # An older key means another device moved to a new one; Locked tells the
    # device to read the keys again and seal its write once more.
    raise ExtensionRecord::Locked, "sealed under key #{key_version}; the current key is #{current}" if key_version.to_i < current
    return errors.add(:key_version, "must be #{current}, the current key") unless key_version == current
    return errors.add(:ciphertext, "is larger than #{MAX_CIPHERTEXT_BYTES / 1.megabyte} MB") if ciphertext.bytesize > MAX_CIPHERTEXT_BYTES
    errors.add(:ciphertext, "is not an encrypted value") unless CollectionCrypto.well_formed?(ciphertext)
  end

  def seal_fields
    return if client_sealed?
    return unless sealing? && sealed_field_changed?
    version = core_key_version
    self.id ||= SecureRandom.uuid
    @opened_values = sealed_fields.to_h { [ _1, read_attribute(_1).to_s ] }
    self.key_version = version
    self.ciphertext = CollectionCrypto.encrypt(sealed_key(version), @opened_values.to_json, sealed_aad(version))
    sealed_fields.each { write_attribute(_1, "") }
  end

  def show_opened_fields
    @client_sealed = false
    return unless @opened_values
    @opened_values.each do |field, value|
      write_attribute(field, value)
      clear_attribute_change(field)
    end
    @opened_values = nil
    @opened = true
  end

  # Re-reads the collection's key version under a share lock, so a save that
  # races a move to a new key fails instead of storing plain text or a
  # ciphertext under a key that was just dropped.
  def match_current_key
    current = ExtensionInstall.lock("FOR SHARE").find_by(account_id: account_id, extension_id: CORE)&.key_version(sealed_collection)
    return unless sealable?
    plain = sealed_fields.all? { read_attribute(_1).to_s.empty? }
    matches = current ? (ciphertext.present? && key_version == current) || (ciphertext.blank? && plain) : ciphertext.blank?
    raise ExtensionRecord::Locked, "#{sealed_collection.tr('_', ' ')} moved to a new key while this was saved; read them again and retry" unless matches
  end
end
