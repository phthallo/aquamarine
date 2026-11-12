# A file an extension stores, such as a person's photo. The device encrypts
# it under a key of its own and keeps that key in the extension's record, so a
# file is exactly as private as that record: unreadable to the server only
# when the collection is end-to-end encrypted. Moving a collection to a new
# key re-encrypts the record without touching its files.
class ExtensionFile < ApplicationRecord
  include AccountScoped

  MAX_BYTES = 1.megabyte
  # Base64 adds a third, plus the version, IV, tag and the image's type.
  MAX_CIPHERTEXT_BYTES = MAX_BYTES * 4 / 3 + 256
  MAX_PER_EXTENSION = 5000

  validates :extension_id, presence: true
  validate :ciphertext_is_acceptable
  validate :extension_has_room, on: :create

  before_validation -> { self.byte_size = ciphertext.to_s.bytesize }

  private

  def ciphertext_is_acceptable
    return errors.add(:ciphertext, "is larger than 1 MB") if ciphertext.to_s.bytesize > MAX_CIPHERTEXT_BYTES
    errors.add(:ciphertext, "is not an encrypted value") unless CollectionCrypto.well_formed?(ciphertext.to_s)
  end

  def extension_has_room
    return unless account && account.extension_files.where(extension_id: extension_id).count >= MAX_PER_EXTENSION
    errors.add(:extension_id, "holds #{MAX_PER_EXTENSION} files already")
  end
end
