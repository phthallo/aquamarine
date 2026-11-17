# Registers an extension's declared collections and tools in the workspace.
# The app sends this when the extension is enabled; removing a registration
# keeps the extension's records, so enabling it again brings them back.
class Api::V1::ExtensionsController < Api::V1::BaseController
  def index
    render json: account.extension_installs.order(:name).map { serialize(_1) }
  end

  # Declared tools reach every member's AI runs and MCP clients.
  before_action :require_manager, only: %i[update destroy]
  before_action :refuse_core, only: %i[update destroy]

  def update
    install = account.extension_installs.find_or_initialize_by(extension_id: params[:extension_id])
    install.update!(name: params[:name], version: params[:version], declaration: declaration)
    render json: serialize(install)
  end

  def destroy
    account.extension_installs.find_by!(extension_id: params[:extension_id]).destroy!
    head :no_content
  end

  private

  def refuse_core
    render json: { error: "#{Sealed::CORE} is reserved for the app itself" }, status: :unprocessable_entity if params[:extension_id] == Sealed::CORE
  end

  def declaration
    raw = params.to_unsafe_h.slice(:collections, :tools).to_h
    { "collections" => raw["collections"] || {}, "tools" => raw["tools"] || [] }.as_json
  end
end
