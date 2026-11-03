class SearchesController < ApplicationController
  before_action :require_account

  def show
    @query = params[:q].to_s.strip
    @pages = @query.present? ? Current.account.pages.active.search(@query).recent.limit(20) : Page.none
    @tasks = @query.present? ? Current.account.tasks.search(@query).order(status: :asc, updated_at: :desc).limit(20) : Task.none
    @projects = @query.present? ? Current.account.projects.active.where("name ILIKE ?", "%#{Project.sanitize_sql_like(@query)}%") : Project.none
    @routines = @query.present? ? Current.account.routines.active.where("name ILIKE ?", "%#{Routine.sanitize_sql_like(@query)}%") : Routine.none
    respond_to do |format|
      format.html
      format.json
    end
  end
end
