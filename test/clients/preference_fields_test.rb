require "test_helper"

class PreferenceFieldsTest < ActiveSupport::TestCase
  SHARED = Rails.root.join("clients/app/src/preference_fields.js")
  EXTENSION = Rails.root.join("clients/extension/preference_fields.js")

  test "the extension carries the same preference fields as the shared module" do
    assert_equal SHARED.read, EXTENSION.read, "copy clients/app/src/preference_fields.js to clients/extension/"
  end

  test "every preference has a field in the clients" do
    keys = SHARED.read.scan(/key: "(\w+)"/).flatten
    # Hash preferences (the task filter) are edited where they apply, not in
    # settings, and theme_style is set by the theme preset pickers.
    assert_equal (Account::Preferences::DEFAULTS.keys - Account::Preferences::HASHES.keys - %w[theme_style]).sort, keys.sort
    assert_equal keys.uniq, keys
  end

  test "the field options match the model's lists" do
    source = SHARED.read
    options = ->(key) { source[/key: "#{key}".*?options: \[(.*?)\] \}/m, 1].scan(/\["(\w+)"/).flatten }
    assert_equal Account::Preferences::THEMES, options.call("theme")
    assert_equal Account::Preferences::ACCENTS, source[/ACCENTS = \[(.*?)\];/m, 1].scan(/\["(\w+)"/).flatten
    assert_equal Account::Preferences::FONTS, options.call("font")
    assert_equal Account::Preferences::DENSITIES, options.call("density")
    assert_equal Account::Preferences::START_PAGES, options.call("start_page")
    assert_equal Account::Preferences::TASK_VIEWS, options.call("task_view")
    assert_equal Account::Preferences::DEFAULTS["sidebar_sections"], options.call("sidebar_sections")
    assert_equal Account::Preferences::WEEK_STARTS, options.call("week_start")
    assert_equal Account::Preferences::TIME_FORMATS, options.call("time_format")
    assert_equal Account::Preferences::DATE_FORMATS, options.call("date_format")
  end
end
