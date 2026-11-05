# Custom domains for published pages. POST check looks the TXT record up
# now; DELETE moves the domain's pages to the main address and needs
# `confirm` while any of them is live.
class Api::V1::PublishingDomainsController < Api::V1::BaseController
  def index
    render json: account.publishing_domains.order(:created_at).map { serialize(_1) }
  end

  def show
    render json: serialize(domain)
  end

  def create
    render json: serialize(account.publishing_domains.create!(host: params.require(:host))), status: :created
  end

  def check
    domain.check!
    render json: serialize(domain)
  end

  def destroy
    moved = domain.remove!(params[:confirm])
    render json: { moved: moved.map { { title: _1.title, path: _1.path, url: _1.url } } }
  end

  private

  def domain
    @domain ||= account.publishing_domains.find(params[:id])
  end
end
