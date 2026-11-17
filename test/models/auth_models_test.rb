require "test_helper"

class AuthModelsTest < ActiveSupport::TestCase
  setup { @identity = Identity.create!(email_address: " Max@Aquamarine.TEST ") }

  test "email addresses are normalised" do
    assert_equal "max@aquamarine.test", @identity.email_address
  end

  test "magic links work once, only for their own address, and expire" do
    link = @identity.magic_links.create!
    assert_equal 8, link.code.length
    assert_nil MagicLink.authenticate(link.code, "someone.else@aquamarine.test")
    assert_nil MagicLink.authenticate(link.code, nil)
    assert_equal link, MagicLink.authenticate(link.code.downcase, " MAX@aquamarine.test ")
    assert_nil MagicLink.authenticate(link.code, @identity.email_address)
    stale = @identity.magic_links.create!
    stale.update!(expires_at: 1.minute.ago)
    assert_nil MagicLink.authenticate(stale.code, @identity.email_address)
  end

  test "sending a magic link enqueues the email" do
    assert_enqueued_emails 1 do
      @identity.send_magic_link
    end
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

  test "passkeys register and authenticate with a sign count that moves forward" do
    client = WebAuthn::FakeClient.new(Aquamarine.origin)
    options = Passkey.registration_options(@identity)
    passkey = Passkey.register(@identity, client.create(challenge: options.challenge), challenge: options.challenge, name: "Laptop")
    assert_equal "Laptop", passkey.name
    assert_equal 1, @identity.passkeys.count

    auth = Passkey.authentication_options
    assert_equal passkey, Passkey.authenticate(client.get(challenge: auth.challenge), challenge: auth.challenge)
    assert_nil Passkey.authenticate(client.get(challenge: auth.challenge), challenge: Passkey.authentication_options.challenge)
  end
end
