class Api::V1::PagesController < Api::V1::BaseController
  def index
    scope = account.pages.active.includes(:tags)
    scope = scope.search(params[:q]) if params[:q].present?
    render json: scope.recent.limit(200).map { serialize(_1).except(:body) }
  end

  def show
    render json: serialize(account.pages.find(params[:id]))
  end

  def create
    page = account.pages.create!(page_params)
    render json: serialize(page), status: :created
  end

  def update
    page = account.pages.find(params[:id])
    page.update!(page_params)
    render json: serialize(page)
  end

  private

  def page_params
    permitted = params.permit(:title, :body, :icon, :parent_id, :template, :favorite, :tag_names)
    permitted[:parent_id] = account.pages.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted
  end
end
