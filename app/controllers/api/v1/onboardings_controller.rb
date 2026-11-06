# Onboarding for the client, desktop and web alike: workday and look
# preferences, then the first projects and optional starter content, which
# marks the workspace onboarded. `at` records the step the person is on, so
# onboarding started on one device resumes there on another.
class Api::V1::OnboardingsController < Api::V1::BaseController
  WORKDAY = %w[timezone work_start work_end time_format week_start].freeze
  LOOK = %w[theme font theme_tokens theme_style].freeze

  def show
    render json: payload
  end

  def update
    account.onboarding_step = params[:at] if params.key?(:at)
    case params[:step]
    when "workday"
      account.update!(preference_params.permit(*WORKDAY, work_days: []))
    when "look"
      account.update!(preference_params.permit(:theme, :font, :theme_style, theme_tokens: {}))
    when "first"
      finish unless account.onboarded?
    end
    account.save! if account.changed?
    render json: payload
  end

  private

  def preference_params
    params.fetch(:preferences, {})
  end

  def finish
    Account.transaction do
      names = Array(params[:projects]).map { _1.to_s.strip }.reject(&:blank?).first(5)
      names.each_with_index { |name, i| account.projects.create!(name: name, position: i) }
      account.update!(onboarded_at: Time.current)
      Seed.starter_content(account) if ActiveModel::Type::Boolean.new.cast(params[:starter])
    end
  end

  def payload
    {
      done: account.onboarded?,
      step: account.onboarding_step || "workday",
      preferences: (WORKDAY + %w[work_days] + LOOK).index_with { account.preference(_1) },
      projects: account.projects.order(:position).pluck(:name)
    }
  end
end
