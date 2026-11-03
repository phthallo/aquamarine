class CapturesController < ApplicationController
  before_action :require_account

  def new
    @capture = Capture.new
  end

  def create
    _capture, tasks = Capture.run!(Current.account, params.require(:capture)[:text], source: "web")
    redirect_to account_inbox_path(Current.account), notice: "#{tasks.size} #{'task'.pluralize(tasks.size)} added."
  rescue ActiveRecord::RecordInvalid
    redirect_to new_account_capture_path(Current.account), alert: "Paste or type something first."
  end
end
