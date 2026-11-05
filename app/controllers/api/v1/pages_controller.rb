class Api::V1::PagesController < Api::V1::BaseController
  before_action :set_page, only: %i[show update archive restore favorite duplicate]

  # Active pages; `archived=1` lists the archived ones with them. Every
  # folder and section comes along so the tree is never missing a branch.
  def index
    scope = params[:archived].present? ? account.pages : account.pages.active
    scope = scope.includes(:tags, :publication)
    records = if params[:q].present?
      scope.notes.search(params[:q]).recent.limit(200)
    else
      scope.where.not(kind: "page").to_a + scope.notes.recent.limit(200)
    end
    render json: records.map { serialize(_1).except(:body) }
  end

  def show
    render json: serialize(@page)
  end

  # Today's daily note, made from the "Daily note" template when there is
  # none yet. `created` tells the client to open it for editing.
  def daily
    page, created = Page.daily_note(account, Time.zone.today)
    render json: serialize(page).merge(created: created), status: created ? :created : :ok
  end

  # `kind` (page, folder or section) is fixed when the page is made.
  def create
    page = account.pages.create!(page_params.merge(params.permit(:kind)))
    render json: serialize(page), status: :created
  end

  def update
    @page.update!(page_params)
    render json: serialize(@page)
  end

  def archive
    @page.archive!(confirm_takedown: params[:confirm_takedown])
    render json: serialize(@page)
  end

  def restore
    @page.restore!
    render json: serialize(@page)
  end

  def favorite
    @page.update!(favorite: !@page.favorite)
    render json: serialize(@page)
  end

  # A copy of the page with its template placeholders filled in.
  def duplicate
    copy = @page.duplicate_from_template
    copy.update!(body: @page.rendered_body)
    render json: serialize(copy), status: :created
  end

  private

  def set_page
    @page = account.pages.find(params[:id])
  end

  def page_params
    permitted = params.permit(:title, :body, :icon, :parent_id, :position, :template, :favorite, :tag_names)
    permitted[:parent_id] = account.pages.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted
  end
end
