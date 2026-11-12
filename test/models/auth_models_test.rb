require "test_helper"

class AuthModelsTest < ActiveSupport::TestCase
  setup { @identity = Identity.create!(email_address: " Max@Aquamarine.TEST ") }

  test "email addresses are normalised" do
    assert_equal "max@aquamarine.test", @identity.email_address
  end

  test "magic links are single use and expire" do
    link = @identity.magic_links.create!
    assert_equal 8, link.code.length
    assert_equal link, MagicLink.authenticate(link.code.downcase)
    assert_nil MagicLink.authenticate(link.code)
    stale = @identity.magic_links.create!
    stale.update!(expires_at: 1.minute.ago)
    assert_nil MagicLink.authenticate(stale.code)
  end

  test "browser sessions expire after thirty days and device sessions do not" do
    browser = @identity.sessions.create!(kind: "browser")
    device = @identity.sessions.create!(kind: "device", name: "Laptop")
    assert_equal browser, Session.resume(browser.token)
    browser.update_column(:created_at, 31.days.ago)
    device.update_column(:created_at, 31.days.ago)
    assert_nil Session.resume(browser.token)
    assert_equal device, Session.resume(device.token)
    assert_nil Session.resume("nope")
  end
end
