class Api::V1::Settings::TagsController < Api::V1::BaseController
  def index
    tags = account.tags.left_joins(:taggings).group(:id).order(:name).select("tags.*, COUNT(taggings.id) AS uses")
    render json: tags.map { serialize(_1).merge(uses: _1.uses) }
  end

  def update
    tag = account.tags.find(params[:id])
    tag.update!(params.permit(:name, :color))
    render json: serialize(tag).merge(uses: tag.taggings.count)
  end

  def destroy
    account.tags.find(params[:id]).destroy!
    head :no_content
  end
end
