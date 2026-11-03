# Optional starter content for a new workspace: one page, one routine, two
# tasks. Chosen during onboarding; never created silently.
module Seed
  def self.starter_content(account)
    page = account.pages.create!(title: "Start here", icon: "🌊", body: <<~MD)
      Pages hold notes. Link one with [[double brackets]], tag it with #tags.

      - Tasks live in the inbox until you plan them onto a day.
      - Press ? anywhere for the keyboard shortcuts.
      - [[Weekly review]] is a template you can copy.
    MD
    account.pages.create!(title: "Weekly review", icon: "🗓", template: true, body: <<~MD)
      # Week of {{date}}

      ## What went well

      ## What slipped

      ## Next week
    MD
    account.tasks.create!(title: "Plan tomorrow", duration_minutes: 10, page: page)
    account.tasks.create!(title: "Try a focus session", duration_minutes: 25)
    routine = account.routines.create!(name: "Morning", icon: "☀️", color: "amber", days: Routine::DAYS.first(5))
    [ [ "Water", 60 ], [ "Shower", 600 ], [ "Breakfast", 900 ], [ "Plan the day", 300 ] ].each_with_index do |(name, seconds), i|
      routine.steps.create!(name: name, estimated_seconds: seconds, position: i)
    end
  end
end
