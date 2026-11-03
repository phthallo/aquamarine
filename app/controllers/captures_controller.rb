class CapturesController < ApplicationController
  before_action :require_account, except: :shared

  # Text shared from another app arrives here without a workspace in the URL.
  def shared
    account = Current.user.accounts.order(:created_at).first
    return redirect_to accounts_path unless account

    redirect_to new_account_capture_path(account, text: params[:text])
  end

  def new
    @capture = Capture.new(text: params[:text])
  end

  def create
    _capture, tasks = Capture.run!(Current.account, params.require(:capture)[:text], source: "web")
    redirect_to account_inbox_path(Current.account), notice: "#{tasks.size} #{'task'.pluralize(tasks.size)} added."
  rescue ActiveRecord::RecordInvalid
    redirect_to new_account_capture_path(Current.account), alert: "Paste or type something first."
  end
end
