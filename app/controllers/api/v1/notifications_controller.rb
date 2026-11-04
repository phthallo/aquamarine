class Api::V1::NotificationsController < Api::V1::BaseController
  def index
    render json: notifications.map { serialize(_1) }
  end

  # `read: false` marks a notification unread again.
  def update
    notification = account.notifications.find(params[:id])
    read = ActiveModel::Type::Boolean.new.cast(params.fetch(:read, true))
    notification.update!(read_at: read ? notification.read_at || Time.current : nil)
    render json: serialize(notification)
  end

  # Row by row rather than update_all so each change reaches the change feed.
  def read_all
    now = Time.current
    account.notifications.unread.find_each { _1.update!(read_at: now) }
    render json: notifications.map { serialize(_1) }
  end

  private

  def notifications
    account.notifications.order(Arel.sql("read_at IS NULL DESC"), created_at: :desc).limit(50)
  end
end
