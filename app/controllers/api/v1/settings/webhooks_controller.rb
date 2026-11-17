# The secret is in the create response only.
class Api::V1::Settings::WebhooksController < Api::V1::Settings::BaseController
  before_action :require_manager, except: :index

  def index
    render json: account.webhooks.order(:created_at).map { serialize(_1) }
  end

  def create
    webhook = account.webhooks.create!(webhook_params)
    render json: serialize(webhook).merge(secret: webhook.secret), status: :created
  end

  def update
    webhook = account.webhooks.find(params[:id])
    webhook.update!(webhook_params)
    render json: serialize(webhook)
  end

  def destroy
    account.webhooks.find(params[:id]).destroy!
    head :no_content
  end

  private

  def webhook_params
    params.permit(:url, :enabled, events: [])
  end
end
