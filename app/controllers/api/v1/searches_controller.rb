class Api::V1::SearchesController < Api::V1::BaseController
  LIMIT = 20

  def show
    query = params[:q].to_s.strip
    return render json: { query: query, pages: [], tasks: [], projects: [], routines: [] } if query.blank?

    render json: {
      query: query,
      pages: account.pages.active.includes(:tags).search(query).recent.limit(LIMIT).map { serialize(_1).except(:body) },
      tasks: account.tasks.includes(:tags).search(query).order(status: :asc, updated_at: :desc).limit(LIMIT).map { serialize(_1) },
      projects: account.projects.active.where("name ILIKE ?", "%#{Project.sanitize_sql_like(query)}%").map { serialize(_1) },
      routines: account.routines.active.where("name ILIKE ?", "%#{Routine.sanitize_sql_like(query)}%").map { serialize(_1) }
    }
  end
end
