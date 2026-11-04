# Turns pasted text into tasks with plain parsing rules. No model call is
# involved; see docs/no-ai.md.
class Capture < ApplicationRecord
  include AccountScoped

  SOURCES = %w[web extension desktop android api].freeze
  BULLET = /\A\s*(?:[-*•]|\d+[.)]|\[ \]|\[x\])\s+/i

  validates :text, presence: true, length: { maximum: 20_000 }
  validates :source, inclusion: { in: SOURCES }

  has_many :tasks, -> { none } # tasks are created, not owned; kept for API symmetry

  def self.run!(account, text, source: "web")
    capture = account.captures.create!(text: text, source: source)
    tasks = capture.extract.map { |attrs| account.tasks.create!(attrs) }
    capture.update!(task_count: tasks.size)
    [ capture, tasks ]
  end

  def extract
    lines = text.lines.map(&:strip).reject(&:blank?)
    candidates = lines.size == 1 ? lines : lines.select { |l| l.match?(BULLET) }
    candidates = lines if candidates.empty? && lines.size <= 5
    candidates.map { |line| parse_line(line.sub(BULLET, "")) }
  end

  private

  def parse_line(line)
    parsed = CaptureParser.new(line, account: account).parse
    {
      title: parsed[:title], project: parsed[:project], due_on: parsed[:due_on], scheduled_at: parsed[:scheduled_at],
      duration_minutes: parsed[:duration_minutes], priority: parsed[:priority], tag_names: parsed[:tags].join(","),
      recurrence: parsed[:recurrence], location: parsed[:location]
    }
  end
end
