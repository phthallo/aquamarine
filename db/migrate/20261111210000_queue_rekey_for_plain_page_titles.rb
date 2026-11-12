# Page titles joined the sealed fields. Encrypted pages sealed before that
# keep their title in plain text until a desktop moves pages to a new key,
# which folds the title into the ciphertext.
class QueueRekeyForPlainPageTitles < ActiveRecord::Migration[8.1]
  ENTRY = [ { extension_id: "aquamarine", collection: "pages", reason: "sealed_fields" } ].to_json

  def up
    execute <<~SQL
      UPDATE accounts SET collections_to_rekey = collections_to_rekey || #{connection.quote(ENTRY)}::jsonb
      WHERE id IN (SELECT DISTINCT account_id FROM pages WHERE ciphertext <> '' AND title <> '')
    SQL
  end

  def down
    execute <<~SQL
      UPDATE accounts SET collections_to_rekey = COALESCE(
        (SELECT jsonb_agg(e) FROM jsonb_array_elements(collections_to_rekey) e WHERE e->>'reason' IS DISTINCT FROM 'sealed_fields'), '[]'::jsonb)
    SQL
  end
end
