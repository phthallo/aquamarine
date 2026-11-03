# Lands on whatever the account chose as its start page.
class StartsController < ApplicationController
  before_action :require_account

  def show
    return redirect_to account_onboarding_path(Current.account) unless Current.account.onboarded?

    redirect_to case Current.account.start_page
    when "inbox" then account_inbox_path(Current.account)
    when "calendar" then account_calendar_path(Current.account)
    when "pages" then account_pages_path(Current.account)
    when "routines" then account_routines_path(Current.account)
    else account_today_path(Current.account)
    end
  end
end
