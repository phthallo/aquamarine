# Development data: one signed-up person with a workspace full of sample
# content. Safe to run twice. Production deployments have nothing to seed.
return unless Rails.env.development?

identity = Identity.find_or_create_by!(email_address: "sam@aquamarine.test")
user = identity.user || User.create!(identity: identity, name: "Sam", timezone: "Europe/London")
account = user.accounts.first || begin
  account = Account.create!(name: "Sam's workspace", timezone: "Europe/London", onboarded_at: Time.current)
  account.add_member(user, role: :owner)
  account
end

Current.account = account
return if account.tasks.any?

Seed.starter_content(account)
work = account.projects.create!(name: "Work", color: "blue", keyword: "work")
home = account.projects.create!(name: "Home", color: "green", keyword: "home")
today = Time.zone.today

account.tasks.create!(title: "Write the release notes", project: work, duration_minutes: 45, priority: 2, scheduled_at: Time.zone.parse("#{today} 09:30"), tag_names: "writing")
account.tasks.create!(title: "Review pull requests", project: work, duration_minutes: 30, scheduled_at: Time.zone.parse("#{today} 11:00"))
account.tasks.create!(title: "Call the dentist", project: home, duration_minutes: 10, due_on: today, priority: 1)
account.tasks.create!(title: "Renew the car insurance", project: home, duration_minutes: 20, due_on: today - 2)
account.tasks.create!(title: "Draft the Q1 plan", project: work, duration_minutes: 90, board_column: 2, status: "planned")
account.tasks.create!(title: "Order new desk lamp", project: home, duration_minutes: 15)
done = account.tasks.create!(title: "Send the invoice", project: work, duration_minutes: 15)
done.complete!

account.calendar_events.create!(title: "Team standup", starts_at: Time.zone.parse("#{today} 10:00"), ends_at: Time.zone.parse("#{today} 10:15"), meeting_url: "https://meet.google.com/abc-defg-hij")
account.calendar_events.create!(title: "Lunch with Priya", starts_at: Time.zone.parse("#{today} 12:30"), ends_at: Time.zone.parse("#{today} 13:30"))

account.focus_sessions.create!(task: done, started_at: 3.hours.ago, ended_at: 2.hours.ago, planned_minutes: 50, outcome: "finished")
account.focus_sessions.create!(started_at: 1.day.ago, ended_at: 1.day.ago + 30.minutes, planned_minutes: 25, outcome: "finished")

routine = account.routines.first
3.times do |i|
  run = routine.start!(now: (i + 1).days.ago.change(hour: 7))
  run.step_runs.each_with_index do |step_run, index|
    at = run.started_at + (index * 7).minutes
    step_run.update!(started_at: at, ended_at: at + (step_run.predicted_seconds * [ 0.8, 1.3, 1.1 ][i]).round.seconds, outcome: "done")
  end
  run.update!(status: "finished", finished_at: run.step_runs.last.ended_at)
end

account.notifications.create!(kind: "routine_due", title: "Morning starts in 10 minutes", body: "to finish by 08:30", path: "/#{account.id}/routines")
puts "Seeded #{account.name} for #{identity.email_address}"
