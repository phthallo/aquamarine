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

  # Publishing a sealed page makes its text public on purpose, so the device
  # sends the title and body it decrypted, and `link_targets`: the page id
  # each [[link]] in the body goes to, keyed by the lowercased link text,
  # since the server cannot read the titles to resolve them. They are used
  # for the check and the snapshot and never saved to the page: a save
  # without the key raises Locked. Only the person's own app may send them;
  # a scoped token could otherwise publish any text as the page.
  def set_page
    @page = account.pages.find(params[:page_id])
    return if @page.readable? || !(action_name == "check" || (action_name == "update" && request.put?))
    unless params[:body].is_a?(String) && params[:title].is_a?(String)
      raise ExtensionRecord::Locked, "this page is end-to-end encrypted; send the title and body to publish it"
    end
    raise ExtensionRecord::Locked, "this page is end-to-end encrypted; publish it from the app" unless Current.session&.full?
    @page.title = params[:title]
    @page.body = params[:body]
    sent = params[:link_targets]
    @page.device_link_targets = sent.respond_to?(:to_unsafe_h) ? sent.to_unsafe_h.to_h { |k, v| [ k.to_s.downcase, v.to_s ] } : {}
  end
end
