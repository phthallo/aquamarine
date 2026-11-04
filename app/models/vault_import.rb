# Imports an Obsidian vault: a zip or a set of .md files. Folders become
# parent pages, each note becomes a page titled by its file name, and a note
# whose title already exists under the same parent is updated in place.
class VaultImport
  MAX_ENTRIES = 5_000
  MAX_NOTE_BYTES = 2.megabytes
  HIDDEN = %r{(\A|/)\.}

  Result = Struct.new(:created, :updated, :skipped, keyword_init: true)

  def initialize(account)
    @account = account
    @result = Result.new(created: 0, updated: 0, skipped: 0)
  end

  def import_zip(io)
    notes = []
    Zip::File.open_buffer(io) do |zip|
      raise ArgumentError, "The archive has more than #{MAX_ENTRIES} files." if zip.size > MAX_ENTRIES
      zip.each do |entry|
        next unless entry.file? && entry.name.end_with?(".md")
        if entry.size > MAX_NOTE_BYTES
          @result.skipped += 1
          next
        end
        notes << [ entry.name, entry.get_input_stream.read.force_encoding(Encoding::UTF_8) ]
      end
    end
    import_notes(notes)
  end

  def import_files(uploads)
    import_notes(uploads.map { |upload| [ upload.original_filename.to_s, upload.read.force_encoding(Encoding::UTF_8) ] })
  end

  # notes: [[path, body], ...] where path is "Folder/Sub/Note.md".
  def import_notes(notes)
    imported = []
    Page.transaction do
      notes.sort_by(&:first).each do |path, body|
        next if path.match?(HIDDEN) || !path.end_with?(".md") || !body.valid_encoding?
        segments = path.delete_prefix("/").split("/").reject(&:blank?)
        title = segments.pop.delete_suffix(".md").strip
        next if title.blank?
        parent = segments.reduce(nil) { |node, name| folder(name, node) }
        page = @account.pages.active.notes.where(parent: parent).find_by("LOWER(title) = ?", title.downcase)
        if page
          page.update!(body: body) if page.body != body
          @result.updated += 1
        else
          page = @account.pages.create!(title: title[0, 200], body: body, parent: parent)
          @result.created += 1
        end
        imported << page
      end
      imported.each(&:refresh_links)
    end
    @result
  end

  private

  def folder(name, parent)
    @account.pages.active.where(parent: parent, kind: %w[page folder]).find_by("LOWER(title) = ?", name.strip.downcase) ||
      @account.pages.create!(title: name.strip[0, 200], parent: parent, kind: "folder")
  end
end
