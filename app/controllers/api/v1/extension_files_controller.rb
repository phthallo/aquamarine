# /api/v1/extensions/<extension>/files[/<id>]: files an extension stores,
# always as ciphertext (see ExtensionFile). Tokens reach them as they reach
# the extension's records.
class Api::V1::ExtensionFilesController < Api::V1::BaseController
  include ExtensionDataAccess
  before_action :set_install

  rescue_from ActiveRecord::RecordNotUnique do
    render json: { error: "a file with that id already exists" }, status: :conflict
  end

  def show
    render json: serialize(files.find(params[:id]))
  end

  # The device names the id, which the ciphertext is bound to.
  def create
    raise ActionController::BadRequest, "id must be a UUID" unless params[:id].to_s.match?(UUID)
    file = files.create!(id: params[:id], ciphertext: params.require(:ciphertext).to_s)
    render json: serialize(file).except(:ciphertext), status: :created
  end

  def destroy
    files.find(params[:id]).destroy!
    head :no_content
  end

  private

  UUID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/

  def set_install
    account.extension_installs.find_by!(extension_id: params[:extension_id])
  end

  def files
    account.extension_files.where(extension_id: params[:extension_id])
  end

  def serialize(file)
    { id: file.id, byte_size: file.byte_size, created_at: file.created_at, ciphertext: file.ciphertext }
  end
end
