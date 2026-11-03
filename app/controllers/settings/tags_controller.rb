class Settings::TagsController < Settings::BaseController
  def index
    @tags = Current.account.tags.left_joins(:taggings).group(:id).order(:name).select("tags.*, COUNT(taggings.id) AS uses")
  end

  def update
    tag = Current.account.tags.find(params[:id])
    tag.update!(params.require(:tag).permit(:name, :color))
    redirect_to account_settings_tags_path(Current.account)
  rescue ActiveRecord::RecordInvalid => e
    redirect_to account_settings_tags_path(Current.account), alert: e.record.errors.full_messages.to_sentence
  end

  def destroy
    Current.account.tags.find(params[:id]).destroy!
    redirect_to account_settings_tags_path(Current.account)
  end
end
