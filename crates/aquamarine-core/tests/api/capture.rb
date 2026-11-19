# Captures the fixtures in this directory from a running Rails server, for
# tests/api.rs. It seeds a throwaway workspace through the models, then
# calls each endpoint with curl and writes one JSON file per call:
# { method, path, status, request, response }. Tokens, secrets and key
# material are replaced with fixed fake values.
#
# CI reruns it and fails when a fixture changes (the API fixtures job in
# .github/workflows/ci.yml). For the same output each run it needs a fresh
# database, Rails in its test environment, and the server and this script
# under one faketime start time in UTC: routines and plans depend on the
# date and weekday. normalize below fixes ids, slugs, ciphertexts and times
# of day.
#
# Never point it at a database with real data. With a server on :3998 that
# uses the same DATABASE_URL:
#
#   export RAILS_ENV=test TZ=UTC DATABASE_URL=postgres://.../aquamarine_apitypes
#   faketime -f '@2026-11-12 09:00:00' bin/rails server -p 3998 &
#   CAPTURE_SERVER=http://127.0.0.1:3998 faketime -f '@2026-11-12 09:00:00' \
#     bin/rails runner crates/aquamarine-core/tests/api/capture.rb
require "open3"
require "tempfile"

abort "CAPTURE_SERVER is not set" unless ENV["CAPTURE_SERVER"]
abort "refusing to seed #{ActiveRecord::Base.connection.current_database}" unless ActiveRecord::Base.connection.current_database.include?("apitypes")

OUT = Pathname(__dir__)
BASE = ENV.fetch("CAPTURE_SERVER")
SCRUB = %w[token secret challenge_token challenge public_key encryption_public_key signing_public_key recovery_public_key ephemeral_public_key
  wrapped_key wrapped_signing_key self_signature rotation_signature signature certificate recovery_check encrypted_private_key secret_digest
  token_certificate key_hint code user_code device_code external_id].freeze
SUMMARY = []
at_exit { puts SUMMARY }

def scrub(value, key = nil)
  case value
  when Hash then value.to_h { |k, v| [ k, scrub(v, k) ] }
  when Array then key == "allowCredentials" || key == "excludeCredentials" ? [] : value.map { scrub(_1, key) }
  when String
    return "fake-#{key.tr('_', '-')}" if SCRUB.include?(key)
    value.gsub(/aqm_[\w.-]+/, "aqm_fake").gsub(/token=[^&"\s]+/, "token=fake").gsub(/code=[^&"\s]+/, "code=fake")
  else value
  end
end

# Values that differ on every run, replaced by fixed ones of the same format.
# Ids and slugs are numbered in the order they first appear, so a record
# keeps one id across the fixtures.
IDS = Hash.new { |ids, id| ids[id] = format("00000000-0000-4000-8000-%012d", ids.size + 1) }
SLUGS = {}
UUID = /\h{8}-\h{4}-\h{4}-\h{4}-\h{12}/
TIME = /\A(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})\z/
CIPHERTEXT = /\Av1\.([\w-]+)\.([\w-]+)\z/
# Seconds counted from the clock while the run goes.
TIMERS = %w[behind_seconds elapsed_seconds].freeze

# Publication slugs end in six random characters (Publication.default_slug).
def collect_slugs(value, key = nil)
  case value
  when Hash then value.each { |k, v| collect_slugs(v, k) }
  when Array then value.each { collect_slugs(_1, key) }
  when String then SLUGS[value] ||= value.sub(/-\w+\z/, "-fake") if key == "slug" && value.include?("-")
  end
end

def normalize(value, key = nil)
  case value
  when Hash then value.to_h { |k, v| [ k, normalize(v, k) ] }
  when Array then value.map { normalize(_1, key) }
  when Integer then TIMERS.include?(key) ? 0 : value
  when String
    # The date stays: faketime fixes it. The time of day does not.
    if (time = TIME.match(value))
      return "#{time[1]}T00:00:00#{time[2]&.tr('1-9', '0')}#{time[3]}"
    end
    # The same lengths, so the value is still a well-formed ciphertext.
    if (sealed = CIPHERTEXT.match(value))
      return "v1.#{'A' * sealed[1].size}.#{'A' * sealed[2].size}"
    end
    text = value.gsub(UUID) { IDS[_1.downcase] }
    text = SLUGS.reduce(text) { |t, (slug, fake)| t.gsub(slug, fake) }
    # A domain's verification token and a passkey's random user handle.
    text.gsub(/aquamarine-verify=\w+/, "aquamarine-verify=fake").sub(/\A\h{64}\z/, "0" * 64)
  else value
  end
end

# One request through curl. `name` writes it as a fixture.
def call(name, method, path, token:, account: nil, body: nil, form: nil)
  args = [ "curl", "-sS", "--max-time", "60", "-X", method, "#{BASE}/api/v1#{path}", "-H", "Accept: application/json", "-w", "\n%{http_code}" ]
  args += [ "-H", "Authorization: Bearer #{token}" ] if token
  args += [ "-H", "X-Aquamarine-Account: #{account}" ] if account
  if form
    form.each { args += [ "-F", _1 ] }
  elsif body
    args += [ "-H", "Content-Type: application/json", "--data-binary", "@-" ]
  end
  out, status = Open3.capture2(*args, stdin_data: body ? body.to_json : "")
  raise "curl failed for #{method} #{path}" unless status.success?
  text, _, code = out.rpartition("\n")
  json = text.strip.empty? ? nil : (JSON.parse(text) rescue raise("#{method} #{path} returned #{code}, not JSON"))
  SUMMARY << "#{code} #{method} #{path}#{name ? " -> #{name}" : ''}"
  if name
    fixture = { method: method, path: path.sub(/\?.*/, ""), status: code.to_i, request: form ? { multipart: form.map { _1.split("=").first } } : body, response: json }
    fixture = scrub(fixture.as_json)
    collect_slugs(fixture)
    File.write(OUT.join("#{name}.json"), JSON.pretty_generate(normalize(fixture)) + "\n")
  end
  json
end

class Holder
  attr_reader :pkey

  def initialize
    @pkey = OpenSSL::PKey::EC.generate("prime256v1")
  end

  def public_key
    CollectionCrypto.encode(@pkey.public_to_der)
  end

  def seal(secret, aad)
    ephemeral = OpenSSL::PKey::EC.generate("prime256v1")
    kek = CollectionCrypto.hkdf(ephemeral.derive(@pkey), salt: ephemeral.public_to_der, info: "#{CollectionCrypto::WRAP_INFO}|#{public_key}")
    { "ephemeral_public_key" => CollectionCrypto.encode(ephemeral.public_to_der), "wrapped_key" => CollectionCrypto.encrypt(kek, secret, aad) }
  end

  def wrap(collection_key, extension_id, collection, version)
    aad = CollectionCrypto.grant_aad(public_key: public_key, extension_id: extension_id, collection: collection, key_version: version)
    { "extension_id" => extension_id, "collection" => collection, "key_version" => version }.merge(seal(collection_key, aad))
  end
end

class Person
  attr_reader :identity, :enc, :signing, :recovery
  attr_accessor :id, :version

  def initialize(identity)
    @identity = identity
    renew
  end

  def renew
    @enc = Holder.new
    @signing = OpenSSL::PKey::EC.generate("prime256v1")
    @recovery = Holder.new
  end

  def sign(message)
    CollectionCrypto.encode(@signing.sign("SHA256", message))
  end

  def signing_public_key
    CollectionCrypto.encode(@signing.public_to_der)
  end

  def key_fields(version, previous: nil)
    message = CollectionCrypto.identity_key_message(identity_id: identity.id, version: version, encryption_public_key: enc.public_key,
      signing_public_key: signing_public_key, recovery_public_key: recovery.public_key)
    fields = { encryption_public_key: enc.public_key, signing_public_key: signing_public_key, recovery_public_key: recovery.public_key, self_signature: sign(message) }
    previous ? fields.merge(rotation_signature: previous.sign("rotate|#{message}")) : fields.merge(recovery_check: "hmac-made-with-the-recovery-code")
  end

  def grant(session_id, holder, version, signing: true)
    aad = ->(part) { CollectionCrypto.identity_grant_aad(public_key: holder.public_key, identity_id: identity.id, version: version, part: part) }
    sealed = holder.seal(enc.pkey.private_to_der, aad.call("encryption"))
    sealed["wrapped_signing_key"] = holder.seal(@signing.private_to_der, aad.call("signing"))["wrapped_key"] if signing
    certificate = sign(CollectionCrypto.device_message(identity_id: identity.id, version: version, session_id: session_id, public_key: holder.public_key, signing: signing))
    sealed.merge("session_id" => session_id, "certificate" => certificate)
  end

  def recovery_grant
    grant = recovery.seal(enc.pkey.private_to_der, "recovery")
    grant.merge("wrapped_signing_key" => recovery.seal(@signing.private_to_der, "recovery")["wrapped_key"])
  end

  def signed(grant, holder_public_key, account_id)
    message = CollectionCrypto.collection_grant_message(account_id: account_id, extension_id: grant["extension_id"], collection: grant["collection"],
      key_version: grant["key_version"], public_key: holder_public_key, ephemeral_public_key: grant["ephemeral_public_key"], wrapped_key: grant["wrapped_key"])
    grant.merge("signature" => sign(message))
  end

  def verify(subject)
    sign(CollectionCrypto.verification_message(identity_id: subject.identity.id, version: subject.version,
      encryption_public_key: subject.enc.public_key, signing_public_key: subject.signing_public_key))
  end
end

def workspace_member(email, name, account)
  identity = Identity.create!(email_address: email)
  user = User.create!(identity: identity, name: name, timezone: "UTC")
  account.add_member(user) if account
  [ identity, user ]
end

# A device of `identity` with a registered public key: [token, holder, session id].
def device(identity, name, account, capture: nil)
  session = identity.sessions.create!(kind: "device", name: name)
  holder = Holder.new
  call(capture, "PUT", "/collection_keys/device", token: session.token, account: account.id, body: { public_key: holder.public_key })
  [ session.token, holder, session.id ]
end

def set_up_key(identity, token, holder, session_id, account, capture: nil)
  person = Person.new(identity)
  json = call(capture, "POST", "/identity_key", token: token, account: account.id,
    body: { key: person.key_fields(1), grant: person.grant(session_id, holder, 1).except("session_id"), recovery_grant: person.recovery_grant })
  person.id = json.fetch("id")
  person.version = 1
  person
end

# --- The workspace ---------------------------------------------------------

identity = Identity.create!(email_address: "kim@example.com")
user = User.create!(identity: identity, name: "Kim", timezone: "UTC")
account = Account.create!(name: "Kim's workspace", timezone: "UTC", onboarded_at: Time.current)
account.add_member(user, role: :owner)
ana_identity, = workspace_member("ana@example.com", "Ana", account)
cy_identity, = workspace_member("cy@example.com", "Cy", account)
A = account.id

desktop, desktop_holder, desktop_id = device(identity, "Desktop", account, capture: "collection_keys_device")
laptop, laptop_holder, laptop_id = device(identity, "Laptop", account)
T = desktop
get = ->(name, path, token: T) { call(name, "GET", path, token: token, account: A) }
post = ->(name, path, body = {}, token: T) { call(name, "POST", path, token: token, account: A, body: body) }
patch = ->(name, path, body, token: T) { call(name, "PATCH", path, token: token, account: A, body: body) }
put = ->(name, path, body, token: T) { call(name, "PUT", path, token: token, account: A, body: body) }
delete = ->(name, path, body = nil, token: T) { call(name, "DELETE", path, token: token, account: A, body: body) }

# Sign-in and server.
call("server_show", "GET", "/server", token: nil)
call("session_github_web", "POST", "/session/github/web", token: nil, body: { device_name: "Phone" })
call("session_github_web_token", "POST", "/session/github/web/token", token: nil, body: { code: "NOPE" })
call("session_code", "POST", "/session/code", token: nil, body: { email_address: "kim@example.com" })
link = identity.magic_links.create!
call("session_create", "POST", "/session", token: nil, body: { code: link.code, email_address: identity.email_address, device_name: "Phone" })
newcomer = Identity.create!(email_address: "new@example.com")
newcomer_token = newcomer.sessions.create!(kind: "device", name: "New").token
call("profile_create", "POST", "/profile", token: newcomer_token, body: { name: "Noor", timezone: "Europe/London" })
extra = call("accounts_create", "POST", "/accounts", token: T, body: { name: "Side project" })
call(nil, "DELETE", "/accounts/#{extra['id']}", token: T)

# Identity keys.
me = set_up_key(identity, desktop, desktop_holder, desktop_id, account, capture: "identity_key_create")
ana_desktop, ana_holder, ana_session = device(ana_identity, "Ana's desktop", account)
ana = set_up_key(ana_identity, ana_desktop, ana_holder, ana_session, account)
post.("identity_key_grants", "/identity_key/grants", { grants: [ me.grant(laptop_id, laptop_holder, 1, signing: false) ] })
post.("identity_key_signatures", "/identity_key/signatures", { signatures: [ { subject_id: ana.id, signature: me.verify(ana) } ] })

# Extensions and their records.
manifests = %w[people recipes].index_with { JSON.parse(Rails.root.join("community/#{_1}/manifest.json").read) }
manifests.each { |id, m| put.("extensions_update", "/extensions/#{id}", m.slice("name", "version", "collections", "tools")) }
get.("extensions_index", "/extensions")
person = post.("extension_records_create", "/extensions/people/records/people", { data: { name: "Lee", birthday: "--04-12" } })
post.(nil, "/extensions/people/records/people", { data: { name: "Mo" } })
patch.("extension_records_update", "/extensions/people/records/people/#{person['id']}", { data: { nickname: "L" } })
get.("extension_records_show", "/extensions/people/records/people/#{person['id']}")
get.("extension_records_index", "/extensions/people/records/people")
bread = post.(nil, "/extensions/recipes/records/recipes", { data: { name: "Banana bread", steps: [ { instruction: "Mash the bananas" } ] } })
REF = "people/#{person['id']}"

# Projects, tasks and tags.
project = post.("projects_create", "/projects", { name: "Garden", color: "green", keyword: "garden" })
side = post.(nil, "/projects", { name: "Taxes" })
patch.("projects_update", "/projects/#{side['id']}", { name: "Taxes 2026" })
post.("projects_archive", "/projects/#{side['id']}/archive")
post.("projects_restore", "/projects/#{side['id']}/restore")
post.("projects_reorder", "/projects/reorder", { ids: [ side["id"], project["id"] ] })
get.("projects_show", "/projects/#{project['id']}")
today = Time.zone.today
parent = post.("tasks_create", "/tasks", { title: "Plant tomatoes", project_id: project["id"], priority: 2, duration_minutes: 45,
  scheduled_at: "#{today}T09:00:00Z", tags: %w[garden outside], record_refs: [ REF ], location: "Allotment" })
post.(nil, "/tasks", { title: "Buy seedlings", parent_id: parent["id"], due_on: today.to_s })
post.(nil, "/tasks", { title: "Water", parent_id: parent["id"] })
weekly = post.(nil, "/tasks", { title: "Mow the lawn", recurrence: "weekly", due_on: (today - 1).to_s, tags: %w[garden] })
inbox = post.(nil, "/tasks", { title: "Call the bank", notes: "About the card" })
patch.("tasks_update", "/tasks/#{inbox['id']}", { title: "Call the bank today", priority: 1, category: "errand" })
post.("tasks_pause", "/tasks/#{parent['id']}/pause")
post.("tasks_resume", "/tasks/#{parent['id']}/resume")
post.("tasks_complete", "/tasks/#{weekly['id']}/complete")
post.("tasks_reopen", "/tasks/#{weekly['id']}/reopen")
post.("tasks_unschedule", "/tasks/#{inbox['id']}/unschedule")
post.("tasks_reorder", "/tasks/reorder", { ids: [ inbox["id"], weekly["id"] ], board_column: 1 })
post.(nil, "/tasks", { title: "Write the report", duration_minutes: 600 })
post.("tasks_autoplan_preview", "/tasks/autoplan", { from: today.to_s, to: today.to_s, preview: true, ids: [ inbox["id"] ] })
post.("tasks_autoplan", "/tasks/autoplan", { from: today.to_s, to: (today + 1).to_s })
gone = post.(nil, "/tasks", { title: "Throwaway" })
delete.("tasks_destroy", "/tasks/#{gone['id']}")
get.("tasks_show", "/tasks/#{parent['id']}")
post.("captures_create", "/captures", { text: "Email Sam tomorrow 3pm #work", source: "api" })
post.("parses_create", "/parse", { text: "Run 5k every monday 7am 30m !2 #health" })

# Pages, still plain.
folder = post.("pages_create_folder", "/pages", { title: "Journal", kind: "folder" })
diary = post.("pages_create", "/pages", { title: "Diary", body: "---\naliases: [Log]\n---\nMet [[Ideas]] #friends\n\n[[#{REF}]]", kind: "page", parent_id: folder["id"] })
ideas = post.(nil, "/pages", { title: "Ideas", body: "Grow beans" })
legacy = post.(nil, "/pages", { title: "Old title", body: "Sealed before titles were" })
patch.("pages_update", "/pages/#{ideas['id']}", { body: "Grow beans and peas", icon: "🌱" })
post.("pages_duplicate", "/pages/#{ideas['id']}/duplicate")
get.("pages_daily", "/pages/daily")
get.("pages_index_reference", "/pages?reference=#{CGI.escape(REF)}")
put.("publication_publish", "/pages/#{ideas['id']}/publication", { display: { author: true, counts: false }, confirm: true })
get.("publication_show", "/pages/#{ideas['id']}/publication")
patch.("publication_update", "/pages/#{ideas['id']}/publication", { display: { badge: false }, password: "garden", expires_at: (today + 30).to_s })
get.("publication_check", "/pages/#{ideas['id']}/publication/check")
put.("publication_publish_conflict", "/pages/#{diary['id']}/publication", { confirm: false })

# Events, still plain.
lunch = post.("calendar_events_create", "/calendar_events", { title: "Lunch with Lee", starts_at: "#{today}T12:00:00Z", ends_at: "#{today}T13:00:00Z",
  location: "Cafe", tags: %w[friends], record_refs: [ REF ] })
birthday = post.(nil, "/calendar_events", { title: "Lee's birthday", starts_at: "#{today}T00:00:00Z", ends_at: "#{today + 1}T00:00:00Z", all_day: true, recurrence: "yearly",
  extension_id: "people", record_id: person["id"] })
legacy_event = post.(nil, "/calendar_events", { title: "Dentist", starts_at: "#{today + 1}T08:00:00Z", ends_at: "#{today + 1}T09:00:00Z", record_refs: [ REF ] })
patch.("calendar_events_update", "/calendar_events/#{lunch['id']}", { meeting_url: "https://meet.example.com/lunch" })
get.("calendar_events_index_extension", "/calendar_events?extension_id=people&record_id=#{person['id']}")
get.("calendar_events_index_reference", "/calendar_events?reference=#{CGI.escape(REF)}")
get.("calendar_events_index_missing", "/calendar_events")

# Routines and focus.
routine = post.("routines_create", "/routines", { name: "Morning", icon: "☀", color: "blue", days: %w[monday tuesday wednesday thursday friday], finish_by: "08:30", halfway_cue: true,
  steps_attributes: [ { name: "Stretch", estimated_seconds: 300 }, { name: "Journal", estimated_minutes: 10, page_id: diary["id"], optional: true } ] })
patch.("routines_update", "/routines/#{routine['id']}", { sound: false, steps_attributes: [ { id: routine["steps"][0]["id"], name: "Stretch well" }, { name: "Tea", estimated_seconds: 120 } ] })
spare = post.(nil, "/routines", { name: "Evening", color: "violet" })
post.("routines_archive", "/routines/#{spare['id']}/archive")
post.("routines_restore", "/routines/#{spare['id']}/restore")
run = post.("routine_runs_create", "/routines/#{routine['id']}/runs", { finish_by: "#{today}T23:30:00Z" })
post.("routine_runs_advance", "/routines/#{routine['id']}/runs/#{run['id']}/advance", { outcome: "done" })
post.("routine_runs_defer", "/routines/#{routine['id']}/runs/#{run['id']}/defer")
get.("routine_runs_show", "/routines/#{routine['id']}/runs/#{run['id']}")
get.("routines_show", "/routines/#{routine['id']}")
post.("routine_runs_abandon", "/routines/#{routine['id']}/runs/#{run['id']}/abandon")
delete.(nil, "/routines/#{spare['id']}")
focus = post.("focus_sessions_create", "/focus_sessions", { task_id: parent["id"], planned_minutes: 25 })
patch.("focus_sessions_update", "/focus_sessions/#{focus['id']}", { delta: 5, auto_extend: true })
post.("focus_sessions_finish", "/focus_sessions/#{focus['id']}/finish", { outcome: "finished", then: "pause", ended_at: Time.current.iso8601 })
get.("focus_sessions_show", "/focus_sessions/#{focus['id']}")
get.("focus_sessions_index", "/focus_sessions")

# Notifications.
account.notifications.create!(kind: "task_due", title: "Plant tomatoes is due", path: "/tasks")
note = account.notifications.create!(kind: "daily_report", title: "Your day", body: "3 tasks done")
patch.("notifications_update", "/notifications/#{note.id}", { read: true })
post.("notifications_read_all", "/notifications/read_all")

# Settings.
post.("settings_devices_create", "/settings/devices", { name: "Raycast", scopes: %w[read:tasks write:tasks] })
spare_device = post.(nil, "/settings/devices", { name: "Old phone" })
delete.(nil, "/settings/devices/#{spare_device['id']}")
hook = post.("settings_webhooks_create", "/settings/webhooks", { url: "https://hooks.example.com/aq", events: %w[task.created page.updated] })
patch.("settings_webhooks_update", "/settings/webhooks/#{hook['id']}", { enabled: false })
spare_hook = post.(nil, "/settings/webhooks", { url: "https://hooks.example.com/old", events: [] })
delete.(nil, "/settings/webhooks/#{spare_hook['id']}")
post.("settings_invitations_create", "/settings/invitations", { email_address: "zoe@example.com" })
invite = account.invitations.pending.last
delete.(nil, "/settings/invitations/#{invite.id}")
delete.(nil, "/settings/members/#{account.memberships.find_by(user: cy_identity.user).id}")
identity.passkeys.create!(external_id: "fake-credential", public_key: "fake", name: "YubiKey")
post.("settings_passkeys_options", "/settings/passkeys/options")
patch.("settings_passkeys_update", "/settings/passkeys/#{identity.passkeys.first.id}", { name: "Blue key" })
patch.("settings_ask_update", "/settings/ask", { ai_enabled: true, ai_model: "claude-sonnet-4-5", ai_api_key: "sk-fake-1234" })
garden_tag = account.tags.find_by!(name: "garden")
patch.("settings_tags_update", "/settings/tags/#{garden_tag.id}", { color: "green" })
delete.(nil, "/settings/tags/#{account.tags.find_by!(name: 'outside').id}")
note = Tempfile.new([ "import", ".md" ])
note.write("# Imported\n\nPlanted beans, see [[Ideas]] #garden\n")
note.flush
call("settings_import", "POST", "/settings/import", token: T, account: A, form: [ "notes[]=@#{note.path};filename=Imported.md" ])
post.("settings_connections_create", "/settings/connections", { provider: "todoist" })
account.connections.create!(provider: "todoist", access_token: "fake", external_account_name: "Kim")
patch.("settings_connections_update", "/settings/connections/todoist", { settings: {} })
post.("ask_create", "/ask", { question: "What did I plant?" })

# AI, per user.
patch.("ai_settings_update", "/ai/settings", { ai_enabled: true })
provider = post.("ai_providers_create", "/ai/providers", { name: "Claude", kind: "anthropic", model: "claude-sonnet-4-5", api_key: "sk-fake-5678" })
patch.("ai_providers_update", "/ai/providers/#{provider['id']}", { model: "claude-opus-4-1", api_key: "" })
spare_provider = post.(nil, "/ai/providers", { name: "Local", kind: "openai", base_url: "http://127.0.0.1:9/v1", model: "llama3" })
delete.(nil, "/ai/providers/#{spare_provider['id']}")
patch.("ai_web_search_update", "/ai/web_search", { kind: "searxng", base_url: "http://127.0.0.1:9", api_key: "" })
server = post.("ai_servers_create", "/ai/servers", { name: "Local tools", url: "http://127.0.0.1:9/mcp", auth_kind: "header", header_name: "X-Key", header_value: "fake" })
patch.("ai_servers_update", "/ai/servers/#{server['id']}", { enabled: false, allowed_tools: [] })
post.("ai_servers_refresh", "/ai/servers/#{server['id']}/refresh")
oauth = post.(nil, "/ai/servers", { name: "Wiki", url: "http://127.0.0.1:9/oauth-mcp", auth_kind: "oauth", oauth_client_id: "aquamarine" })
post.("ai_servers_sign_in", "/ai/servers/#{oauth['id']}/sign_in")
RemoteMcpServer.find(oauth["id"]).update_columns(tools: [ { "name" => "search", "description" => "Search the wiki", "read_only" => true } ], tools_refreshed_at: Time.current)
first = AiRun.create!(user: user, account: account, prompt: "Plan my garden week", status: "done", reply: "Here is a plan.")
second = AiRun.create!(user: user, account: account, conversation_id: first.id, prompt: "Add watering", status: "done",
  reply: "Which days?", question: { "text" => "Which days?", "options" => %w[Mon Thu] })
proposed = AiAction.create!(ai_run: second, user: user, account: account, tool: "tasks_create", arguments: { "title" => "Water beds" }, summary: "Create task Water beds")
rejected = AiAction.create!(ai_run: second, user: user, account: account, tool: "tasks_create", arguments: { "title" => "Weed" }, summary: "Create task Weed")
post.("ai_actions_apply", "/ai/actions/#{proposed.id}/apply")
post.("ai_actions_reject", "/ai/actions/#{rejected.id}/reject")
post.("ai_actions_undo", "/ai/actions/#{proposed.id}/undo")
mcp = AiAction.create!(user: user, account: account, tool: "notes_update", client: "Claude Desktop", status: "applied", arguments: { "id" => ideas["id"] },
  summary: "Update note", applied_at: Time.current, undo: { "kind" => "noop" })
get.("ai_actions_index", "/ai/actions")
get.("ai_runs_index", "/ai/runs")
get.("ai_runs_show", "/ai/runs/#{second.id}")
get.("ai_runs_conversation", "/ai/runs/#{second.id}/conversation")
third = AiRun.create!(user: user, account: account, prompt: "Throwaway", status: "failed", error: "The model did not answer.")
delete.(nil, "/ai/runs/#{third.id}")
get.("ai_settings_show", "/ai/settings")
get.("ai_providers_index", "/ai/providers")
get.("ai_servers_index", "/ai/servers")

# End-to-end encryption of pages and calendar events, the way the desktop
# turns it on; then a page and an event sealed before a field joined the
# sealed ones.
keys = {}
seal_core = lambda do |collection|
  rows = get.("encryption_core_records_#{collection}", "/extensions/aquamarine/encryption/#{collection}/records")
  key = SecureRandom.random_bytes(32)
  records = rows.map do |row|
    aad = CollectionCrypto.record_aad(account_id: A, extension_id: "aquamarine", collection: collection, record_id: row["id"], key_version: 1)
    { id: row["id"], updated_at: row["updated_at"], ciphertext: CollectionCrypto.encrypt(key, row["data"].to_json, aad) }
  end
  grants = { me.id => me.enc, ana.id => ana.enc }.map { |id, h| me.signed(h.wrap(key, "aquamarine", collection, 1), h.public_key, A).merge("identity_key_id" => id) }
  put.("encryption_update_#{collection}", "/extensions/aquamarine/encryption/#{collection}", { key_version: 1, records: records, grants: grants })
  keys[collection] = key
end
cursor_before_sealing = get.(nil, "/me")["cursor"]
seal_core.("pages")
seal_core.("calendar_events")
seal = ->(collection, id, fields) { CollectionCrypto.encrypt(keys[collection], fields.to_json, CollectionCrypto.record_aad(account_id: A, extension_id: "aquamarine", collection: collection, record_id: id, key_version: 1)) }
Page.where(id: legacy["id"]).update_all(title: "Old title", ciphertext: seal.("pages", legacy["id"], { body: "Sealed before titles were" }))
CalendarEvent.where(id: legacy_event["id"]).update_all(record_refs: REF,
  ciphertext: seal.("calendar_events", legacy_event["id"], { title: "Dentist", location: "", meeting_url: "" }))

sealed_page_id = SecureRandom.uuid
post.("pages_create_sealed", "/pages", { id: sealed_page_id, kind: "page", ciphertext: seal.("pages", sealed_page_id, { title: "Secret", body: "Hidden #private" }),
  key_version: 1, tag_names: "private", category: "", date: nil })
patch.("pages_update_sealed", "/pages/#{diary['id']}", { ciphertext: seal.("pages", diary["id"], { title: "Diary", body: "Changed" }), key_version: 1, tag_names: "friends" })
patch.("pages_update_locked", "/pages/#{ideas['id']}", { title: "Plain title" })
post.("pages_duplicate_locked", "/pages/#{ideas['id']}/duplicate")
get.("pages_show_sealed", "/pages/#{diary['id']}")
get.("pages_show_legacy", "/pages/#{legacy['id']}")
post.("pages_favorite", "/pages/#{diary['id']}/favorite")
post.("pages_archive", "/pages/#{legacy['id']}/archive")
post.("pages_restore", "/pages/#{legacy['id']}/restore")
post.("pages_archive_conflict", "/pages/#{ideas['id']}/archive")
get.("pages_index", "/pages?archived=1")
post.("publication_check_sealed", "/pages/#{ideas['id']}/publication/check", { title: "Ideas", body: "Grow beans, see [[Diary]]", link_targets: { "diary" => diary["id"] } })
sealed_event_id = SecureRandom.uuid
post.("calendar_events_create_sealed", "/calendar_events", { id: sealed_event_id, starts_at: "#{today}T18:00:00Z", ends_at: "#{today}T19:00:00Z",
  ciphertext: seal.("calendar_events", sealed_event_id, { title: "Therapy", location: "", meeting_url: "", record_refs: "" }), key_version: 1 })
patch.("calendar_events_update_sealed", "/calendar_events/#{lunch['id']}",
  { ciphertext: seal.("calendar_events", lunch["id"], { title: "Lunch", location: "Cafe", meeting_url: "", record_refs: REF }), key_version: 1, all_day: false })
get.("calendar_events_show_sealed", "/calendar_events/#{lunch['id']}")
get.("calendar_events_show_legacy", "/calendar_events/#{legacy_event['id']}")
get.("calendar_events_index_tag", "/calendar_events?tag=friends")
delete.(nil, "/calendar_events/#{birthday['id']}")

# An extension collection moved to end-to-end encryption, its records as
# ciphertext, and a file.
recipes_key = SecureRandom.random_bytes(32)
rows = get.(nil, "/extensions/recipes/records/recipes")
records = rows.map do |row|
  aad = CollectionCrypto.record_aad(account_id: A, extension_id: "recipes", collection: "recipes", record_id: row["id"], key_version: 1)
  { id: row["id"], updated_at: row["updated_at"], ciphertext: CollectionCrypto.encrypt(recipes_key, row["data"].to_json, aad) }
end
grants = { me.id => me.enc, ana.id => ana.enc }.map { |id, h| me.signed(h.wrap(recipes_key, "recipes", "recipes", 1), h.public_key, A).merge("identity_key_id" => id) }
put.("encryption_update_recipes", "/extensions/recipes/encryption/recipes", { key_version: 1, records: records, grants: grants })
cake = SecureRandom.uuid
cake_aad = CollectionCrypto.record_aad(account_id: A, extension_id: "recipes", collection: "recipes", record_id: cake, key_version: 1)
post.("extension_records_create_sealed", "/extensions/recipes/records/recipes", { id: cake, ciphertext: CollectionCrypto.encrypt(recipes_key, { name: "Cake" }.to_json, cake_aad), key_version: 1 })
get.("extension_records_index_sealed", "/extensions/recipes/records/recipes")
get.("extension_records_index_stamps", "/extensions/recipes/records/recipes?stamps=1")
get.("extension_records_index_ids", "/extensions/recipes/records/recipes?ids=#{bread['id']}")
mo = post.(nil, "/extensions/people/records/people", { data: { name: "Gone" } })
delete.("extension_records_destroy", "/extensions/people/records/people/#{mo['id']}")
file_id = SecureRandom.uuid
post.("extension_files_create", "/extensions/recipes/files", { id: file_id, ciphertext: CollectionCrypto.encrypt(recipes_key, "photo bytes", "file") })
get.("extension_files_show", "/extensions/recipes/files/#{file_id}")
delete.(nil, "/extensions/recipes/files/#{file_id}")

# A member joins after encryption: the desktop passes on the keys.
bo_identity, = workspace_member("bo@example.com", "Bo", account)
bo_desktop, bo_holder, bo_session = device(bo_identity, "Bo's desktop", account)
bo = set_up_key(bo_identity, bo_desktop, bo_holder, bo_session, account)
post.("collection_keys_create", "/collection_keys", { grants: %w[pages calendar_events].map { |c| me.signed(bo.enc.wrap(keys[c], "aquamarine", c, 1), bo.enc.public_key, A).merge("identity_key_id" => bo.id) } })
# A key Ana passed on to Kim, which Kim's desktop countersigns.
CollectionKey.where(account: account, identity_key_id: me.id, extension_id: "recipes").delete_all
from_ana = ana.signed(me.enc.wrap(recipes_key, "recipes", "recipes", 1), me.enc.public_key, A).merge("identity_key_id" => me.id)
granted = call(nil, "POST", "/collection_keys", token: ana_desktop, account: A, body: { grants: [ from_ana ] })
post.("collection_keys_countersign", "/collection_keys/countersign", { signatures: [ { id: granted.first["id"], signature: me.signed(from_ana, me.enc.public_key, A)["signature"] } ] })

# A token that carries keys, for an MCP client.
token_holder = Holder.new
token_secret = SecureRandom.random_bytes(32)
post.("settings_devices_create_key_token", "/settings/devices", { name: "Claude", scopes: %w[read:extensions write:extensions], key_token: {
  secret_digest: CollectionCrypto.digest(token_secret), public_key: token_holder.public_key,
  encrypted_private_key: CollectionCrypto.encrypt(CollectionCrypto.token_key(token_secret, token_holder.public_key), token_holder.pkey.private_to_der, "token|#{token_holder.public_key}"),
  expires_at: 30.days.from_now.iso8601, certificate: me.sign(CollectionCrypto.key_token_message(account_id: A, public_key: token_holder.public_key)), signer_id: me.id,
  grants: [ token_holder.wrap(recipes_key, "recipes", "recipes", 1) ] } })

get.("collection_keys_index", "/collection_keys")
get.("identity_key_show", "/identity_key")

# Reads of everything above.
get.("me_show", "/me")
patch.("me_update", "/me", { preferences: { theme: "dark", work_days: %w[monday tuesday wednesday thursday] } })
get.("onboarding_show", "/onboarding")
patch.("onboarding_update", "/onboarding", { step: "workday", preferences: { work_start: "08:00" }, at: "look", answers: { uses: %w[study], hours: "evenings" } })
get.("today_show", "/today")
get.("calendar_show", "/calendar?from=#{today}&to=#{today + 1}")
get.("search_show", "/search?q=garden")
get.("report_show", "/report")
get.("tasks_index", "/tasks")
get.("tasks_index_reference", "/tasks?reference=#{CGI.escape(REF)}")
get.("projects_index", "/projects?archived=1")
get.("routines_index", "/routines?archived=1")
get.("notifications_index", "/notifications")
get.("publishing_domains_index", "/publishing_domains")
get.("settings_devices_index", "/settings/devices")
get.("settings_webhooks_index", "/settings/webhooks")
get.("settings_members_index", "/settings/members")
get.("settings_passkeys_index", "/settings/passkeys")
get.("settings_ask_show", "/settings/ask")
get.("settings_tags_index", "/settings/tags")
get.("settings_connections_index", "/settings/connections")
get.("changes_index", "/changes?since=0")
get.("changes_index_sealed", "/changes?since=#{cursor_before_sealing}")
get.("unauthenticated", "/me", token: "aqm_nope")

# Publishing domains and the takedown last, so the reads above see them.
domain = post.("publishing_domains_create", "/publishing_domains", { host: "notes.example.org" })
get.("publishing_domains_show", "/publishing_domains/#{domain['id']}")
post.("publishing_domains_check","/publishing_domains/#{domain['id']}/check")
delete.("publishing_domains_destroy", "/publishing_domains/#{domain['id']}", { confirm: true })
delete.("publication_unpublish", "/pages/#{ideas['id']}/publication", { confirm_takedown: true })

# Rotating the account key keeps the desktop and re-wraps every key it signed.
old = me.dup
me.renew
me.version = 2
held = CollectionKey.where(identity_key_id: old.id, signer_id: old.id).map do |grant|
  secret = grant.extension_id == "recipes" ? recipes_key : keys.fetch(grant.collection)
  me.signed(me.enc.wrap(secret, grant.extension_id, grant.collection, grant.key_version), me.enc.public_key, grant.account_id).merge("account_id" => grant.account_id)
end
me.id = put.("identity_key_rotate", "/identity_key/rotate", { key: me.key_fields(2, previous: old), grants: [ me.grant(desktop_id, desktop_holder, 2) ], recovery_grant: me.recovery_grant,
  collection_keys: held, signatures: [ { subject_id: ana.id, signature: me.verify(ana) } ], revoke_session_ids: [] })&.fetch("id", nil)

