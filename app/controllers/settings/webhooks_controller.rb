class Settings::WebhooksController < Settings::BaseController
  def index
    @webhooks = Current.account.webhooks.order(:created_at)
    @webhook = Webhook.new(events: Webhook::EVENTS)
  end

  def create
    @webhook = Current.account.webhooks.new(webhook_params)
    if @webhook.save
      redirect_to account_settings_webhooks_path(Current.account), notice: "Webhook added."
    else
      @webhooks = Current.account.webhooks.order(:created_at)
      flash.now[:alert] = @webhook.errors.full_messages.to_sentence
      render :index, status: :unprocessable_entity
    end
  end

  def update
    webhook = Current.account.webhooks.find(params[:id])
    webhook.update!(enabled: !webhook.enabled)
    redirect_to account_settings_webhooks_path(Current.account)
  end

  def destroy
    Current.account.webhooks.find(params[:id]).destroy!
    redirect_to account_settings_webhooks_path(Current.account), notice: "Webhook removed."
  end

  private

  def webhook_params
    params.require(:webhook).permit(:url, events: [])
  end
end
