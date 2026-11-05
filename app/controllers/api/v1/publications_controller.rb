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
    if request.patch?
      publication = @page.publication or raise ActiveRecord::RecordNotFound
      return render json: serialize(publication.update_settings!(display: display_params, access: access_params))
    end
    render json: serialize(Publication.publish_checked!(@page, by: Current.user, confirm: params[:confirm], display: display_params, access: access_params))
  rescue Publication::LinksNeedConfirming => e
    render json: { error: e.message, items: e.items }, status: :conflict
  end

  def destroy
    publication = @page.publication or raise ActiveRecord::RecordNotFound
    render json: serialize(publication.unpublish!(params[:confirm_takedown]))
  end

  private

  def display_params
    params[:display].is_a?(ActionController::Parameters) ? params[:display].permit(*Publication::DISPLAY) : nil
  end

  def access_params
    params.permit(:password, :expires_at, :slug, :domain_id)
  end

  def set_page
    @page = account.pages.find(params[:page_id])
  end
end
