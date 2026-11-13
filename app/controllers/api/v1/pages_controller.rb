class Api::V1::PagesController < Api::V1::BaseController
  before_action :set_page, only: %i[show update archive restore favorite duplicate]

  # Active pages; `archived=1` lists the archived ones with them. Every
  # folder and section comes along so the tree is never missing a branch.
  # Notes come 200 at a time; `offset` skips that many. Folders and sections
  # are not paged and only come with the first page (offset 0).
  def index
    scope = params[:archived].present? ? account.pages : account.pages.active
    scope = scope.includes(:tags, :publication)
    records = if params[:reference].present?
      note_page(scope.notes.referring_to(params[:reference].to_s))
    elsif params[:q].present?
      note_page(scope.notes.search(params[:q]))
    else
      structure = offset.zero? ? scope.where.not(kind: "page").to_a : []
      structure + note_page(scope.notes)
    end
    render json: records.map { serialize(_1).except(:body, :ciphertext) }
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
    page = account.pages.new(page_params.merge(params.permit(:kind)))
    page.id = sealed_id if params[:ciphertext].present?
    assign_sealed(page)
    page.save!
    render json: serialize(page), status: :created
  end

  def update
    @page.assign_attributes(page_params)
    assign_sealed(@page)
    @page.save!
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

  # A copy of the page with its template placeholders filled in. A sealed
  # body the request cannot read is copied on the device instead.
  def duplicate
    raise ExtensionRecord::Locked, "this page is end-to-end encrypted; copy it on a device that holds the key" unless @page.readable?
    copy = @page.duplicate_from_template
    copy.update!(body: @page.rendered_body)
    render json: serialize(copy), status: :created
  end

  private

  NOTE_LIMIT = 200
  MAX_OFFSET = 1_000_000

  # The id breaks ties so pages never repeat or skip a note.
  def note_page(notes)
    notes.recent.order(:id).limit(NOTE_LIMIT).offset(offset)
  end

  def offset
    @offset ||= params[:offset].to_s.match?(/\A\d+\z/) ? [ params[:offset].to_i, MAX_OFFSET ].min : 0
  end

  def set_page
    @page = account.pages.find(params[:id])
  end

  # A title and body the device encrypted together, with what it parsed
  # from the body: `category`, `date` and `tag_names`.
  def assign_sealed(page)
    return if params[:ciphertext].blank?
    raise ActionController::BadRequest, "send the title and body or ciphertext, not both" if params.key?(:body) || params.key?(:title)
    page.assign_sealed_body(params[:ciphertext], params.require(:key_version),
      category: params[:category], date: params[:date], tag_names: params[:tag_names])
  end

  # The record id is bound into the ciphertext, so a device sealing a new
  # page picks it.
  def sealed_id
    raise ActionController::BadRequest, "id must be a UUID" unless params[:id].to_s.match?(Api::V1::ExtensionRecordsController::UUID)
    params[:id]
  end

  def page_params
    permitted = params.permit(:title, :body, :icon, :parent_id, :position, :template, :favorite, :tag_names)
    permitted[:parent_id] = account.pages.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted
  end
end
