# A page's publication. PUT publishes or republishes the page as it is now;
# DELETE takes the public copy down.
class Api::V1::PublicationsController < Api::V1::BaseController
  before_action :set_page

  def show
    publication = @page.publication or raise ActiveRecord::RecordNotFound
    render json: serialize(publication)
  end

  def update
    display = params[:display].is_a?(ActionController::Parameters) ? params[:display].permit(*Publication::DISPLAY) : nil
    publication = Publication.publish!(@page, by: Current.user, display: display)
    render json: serialize(publication)
  end

  def destroy
    publication = @page.publication or raise ActiveRecord::RecordNotFound
    publication.takedown!("unpublished") if publication.taken_down_at.nil?
    render json: serialize(publication)
  end

  private

  def set_page
    @page = account.pages.find(params[:page_id])
  end
end
