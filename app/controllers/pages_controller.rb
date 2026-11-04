class PagesController < ApplicationController
  before_action :require_account
  before_action :set_page, only: %i[show edit update destroy archive restore favorite duplicate]

  def index
    @tag = params[:tag].presence
    @tagged = Current.account.pages.active.tagged(@tag).order(:title) if @tag
    @roots = Current.account.pages.active.roots.where(template: false).order(:position, :created_at).includes(:children)
    @templates = Current.account.pages.active.templates.order(:title)
    @favorites = Current.account.pages.active.favorites.order(:title)
    @recent = Current.account.pages.active.where(template: false).recent.limit(8)
    @archived = Current.account.pages.archived.recent.limit(20)
  end

  def show
    respond_to do |format|
      format.html do
        @tasks = @page.tasks.open.ordered
        @task = Task.new
        @backlinks = @page.backlinks.active.order(:title)
        @html = helpers.markdown(@page.body)
        @outline = MarkdownRenderer.outline(@html)
      end
      format.md { send_data @page.body, filename: "#{@page.display_title.tr('/', '-')}.md", type: "text/markdown" }
    end
  end

  def daily
    page, created = Page.daily_note(Current.account, Time.zone.today)
    redirect_to created ? edit_account_page_path(Current.account, page) : account_page_path(Current.account, page)
  end

  def new
    @page = Current.account.pages.new(parent_id: parent_id, template: params[:template] == "1")
  end

  def create
    @page = Current.account.pages.new(page_params)
    if @page.save
      redirect_to account_page_path(Current.account, @page)
    else
      render :new, status: :unprocessable_entity
    end
  end

  def edit; end

  def update
    if @page.update(page_params)
      respond_to do |format|
        format.json { render json: { saved_at: @page.updated_at.iso8601 } }
        format.html { redirect_to account_page_path(Current.account, @page) }
      end
    else
      respond_to do |format|
        format.json { render json: { error: @page.errors.full_messages.to_sentence }, status: :unprocessable_entity }
        format.html { render :edit, status: :unprocessable_entity }
      end
    end
  end

  def destroy
    @page.destroy!
    redirect_to account_pages_path(Current.account), notice: "Page deleted."
  end

  def archive
    @page.archive!
    redirect_to account_pages_path(Current.account)
  end

  def restore
    @page.restore!
    redirect_to account_page_path(Current.account, @page)
  end

  def favorite
    @page.update!(favorite: !@page.favorite)
    redirect_to account_page_path(Current.account, @page)
  end

  def duplicate
    copy = @page.duplicate_from_template
    copy.update!(body: @page.rendered_body)
    redirect_to edit_account_page_path(Current.account, copy)
  end

  private

  def set_page
    @page = Current.account.pages.find(params[:id])
  end

  def parent_id
    params[:parent_id].present? ? Current.account.pages.find(params[:parent_id]).id : nil
  end

  def page_params
    permitted = params.require(:page).permit(:title, :body, :icon, :template, :parent_id, :tag_names, :position)
    permitted[:parent_id] = Current.account.pages.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted
  end
end
