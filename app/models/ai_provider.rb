# A model endpoint one user set up for their own AI: Anthropic, or anything
# that speaks the OpenAI chat completions API (OpenAI, Ollama, LM Studio, a
# self-hosted server). Belongs to the user, not a workspace, so other members
# of a shared workspace never see it. The key never leaves the server.
class AiProvider < ApplicationRecord
  KINDS = %w[anthropic openai].freeze
  DEFAULT_BASE_URLS = { "anthropic" => "https://api.anthropic.com", "openai" => "https://api.openai.com/v1" }.freeze

  belongs_to :user

  encrypts :api_key

  validates :name, presence: true, length: { maximum: 80 }
  validates :kind, inclusion: { in: KINDS }
  validates :model, presence: true, length: { maximum: 120 }, format: { with: /\A[\w.:\/@-]+\z/ }
  validates :api_key, length: { maximum: 2_000 }
  validate :base_url_is_reachable_from_here

  # The clients append these paths themselves, but providers' docs often show the full request URL.
  REQUEST_PATHS = { "anthropic" => "/v1/messages", "openai" => "/chat/completions" }.freeze

  before_validation do
    url = base_url.to_s.strip.chomp("/")
    url = url.delete_suffix(REQUEST_PATHS[kind]) if REQUEST_PATHS[kind]
    self.base_url = url.chomp("/").presence
  end
  after_save :deselect_others, if: -> { saved_change_to_selected? && selected? }

  scope :ordered, -> { order(:created_at) }

  def endpoint
    base_url || DEFAULT_BASE_URLS.fetch(kind)
  end

  def key_hint
    api_key.present? ? "…#{api_key.last(4)}" : nil
  end

  def client
    kind == "anthropic" ? Ai::AnthropicClient.new(self) : Ai::OpenaiClient.new(self)
  end

  def as_json(*)
    { id: id, name: name, kind: kind, base_url: base_url, endpoint: endpoint, model: model, selected: selected,
      key_set: api_key.present?, key_hint: key_hint, created_at: created_at }
  end

  private

  def base_url_is_reachable_from_here
    return if base_url.blank?
    problem = OutboundUrl.problem(base_url) and errors.add(:base_url, problem)
  end

  def deselect_others
    user.ai_providers.where.not(id: id).update_all(selected: false)
  end
end
