require "test_helper"

class VaultTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("vault@aquamarine.test")
    Current.account = @account
  end

  test "import builds folders as parent pages and keeps frontmatter tags" do
    result = VaultImport.new(@account).import_notes([
      [ "Work/Plans/Q1.md", "---\ntags: [plan]\n---\n# Q1\n[[Q2]]" ],
      [ "Work/Plans/Q2.md", "later" ],
      [ "Home.md", "root note" ],
      [ ".obsidian/workspace.md", "ignored" ],
      [ "notes.txt", "ignored" ]
    ])
    assert_equal 3, result.created
    assert_equal 5, @account.pages.count
    q1 = @account.pages.find_by!(title: "Q1")
    assert_equal %w[Work Plans], q1.ancestors.map(&:title)
    assert_equal [ "plan" ], q1.tags.map(&:name)
    assert_equal [ "Q2" ], q1.linked_pages.map(&:title)
    assert_nil @account.pages.find_by(title: "workspace")
    assert_nil @account.pages.find_by(title: "notes")
  end

  test "importing the same note again updates it in place" do
    VaultImport.new(@account).import_notes([ [ "Home.md", "v1" ] ])
    result = VaultImport.new(@account).import_notes([ [ "home.md", "v2" ] ])
    assert_equal 1, result.updated
    assert_equal 1, @account.pages.count
    assert_equal "v2", @account.pages.first.body
  end

  test "zip import reads nested notes and rejects oversized ones" do
    zip = Zip::OutputStream.write_buffer do |z|
      z.put_next_entry("Vault/A.md"); z.write("a")
      z.put_next_entry("Vault/big.md"); z.write("x" * (VaultImport::MAX_NOTE_BYTES + 1))
    end
    result = VaultImport.new(@account).import_zip(StringIO.new(zip.string))
    assert_equal 1, result.created
    assert_equal 1, result.skipped
    assert_equal "Vault", @account.pages.find_by!(title: "A").parent.title
  end

  test "export round-trips through import" do
    parent = @account.pages.create!(title: "Work")
    @account.pages.create!(title: "Plan: 2026", body: "hello", parent: parent, tag_names: "a, b")
    @account.pages.create!(title: "Raw", body: "---\nmine: yes\n---\nkept")
    @account.pages.create!(title: "Escape", parent: @account.pages.create!(title: ".."))
    zip = VaultExport.new(@account).to_zip
    names = Zip::File.open_buffer(StringIO.new(zip)).map { |e| [ e.name, e.get_input_stream.read ] }.to_h
    assert_equal [ "Raw.md", "Untitled.md", "Untitled/Escape.md", "Work.md", "Work/Plan- 2026.md" ], names.keys.sort
    assert_match(/\A---\ntags:\n- a\n- b\n.*---\nhello\z/m, names["Work/Plan- 2026.md"])
    assert_equal "---\nmine: yes\n---\nkept", names["Raw.md"]

    _, _, other = create_workspace("other@aquamarine.test")
    Current.account = other
    VaultImport.new(other).import_zip(StringIO.new(zip))
    plan = other.pages.find_by!(title: "Plan- 2026")
    assert_equal "Work", plan.parent.title
    assert_equal %w[a b], plan.tags.map(&:name).sort
  end

  test "export is scoped to the account" do
    _, _, other = create_workspace("other@aquamarine.test")
    other.pages.create!(title: "Secret", body: "x")
    zip = VaultExport.new(@account).to_zip
    assert_empty Zip::File.open_buffer(StringIO.new(zip)).map(&:name)
  end
end
