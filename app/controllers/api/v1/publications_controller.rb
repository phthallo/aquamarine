# A page's publication. PUT publishes or republishes the page as it is now;
# DELETE takes the public copy down.
class Api::V1::PublicationsController < Api::V1::BaseController
  before_action :set_page

  def show
    publication = @page.publication or raise ActiveRecord::RecordNotFound
    render json: serialize(publication)
  end

  def check
    render json: { items: Publication.check(@page) }
  end

  # PUT publishes the page as it is now. Links that would go grey need
  # `confirm: true`; without it the answer is 409 with the list `check`
  # gives. PATCH changes the settings and keeps the snapshot.
  def update
    return update_settings if request.patch?
    items = Publication.check(@page)
    if items.any? { _1[:blocking] } && !ActiveModel::Type::Boolean.new.cast(params[:confirm])
      return render json: { error: "Some links will not work for visitors.", items: items }, status: :conflict
    end
    publication = Publication.publish!(@page, by: Current.user, display: display_params, access: access_params)
    render json: serialize(publication)
  end

  def destroy
    publication = @page.publication or raise ActiveRecord::RecordNotFound
    if publication.taken_down_at.nil?
      Publication.guard!(publication, params[:confirm_takedown]) if Publication.linking_to([ publication ]).exists?
      publication.takedown!("unpublished")
    end
    render json: serialize(publication)
  end

  private

  def update_settings
    publication = @page.publication or raise ActiveRecord::RecordNotFound
    publication.display = publication.display.merge(Publication.clean_display(display_params))
    publication.assign_access(access_params)
    publication.save!
    render json: serialize(publication)
  end

  def display_params
    params[:display].is_a?(ActionController::Parameters) ? params[:display].permit(*Publication::DISPLAY) : nil
  end

  def access_params
    params.permit(:password, :expires_at)
  end

  def set_page
    @page = account.pages.find(params[:page_id])
  end
end
