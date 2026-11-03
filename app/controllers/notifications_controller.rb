class NotificationsController < ApplicationController
  before_action :require_account

  def index
    @notifications = Current.account.notifications.recent
  end

  def update
    notification = Current.account.notifications.find(params[:id])
    notification.update!(read_at: Time.current)
    redirect_to notification.path.presence || account_notifications_path(Current.account)
  end

  def read_all
    Current.account.notifications.unread.update_all(read_at: Time.current)
    redirect_to account_notifications_path(Current.account)
  end
end
