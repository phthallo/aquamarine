class Api::V1::Settings::ImportsController < Api::V1::BaseController
  # Multipart: `vault` is a zip, or `notes[]` are Markdown files.
  def create
    upload = params[:vault]
    files = Array(params[:notes]).reject(&:blank?)
    import = VaultImport.new(account)
    result = if upload.present?
      import.import_zip(upload.tempfile)
    elsif files.any?
      import.import_files(files)
    end
    return render json: { error: "Choose a vault zip or some .md files." }, status: :unprocessable_entity unless result

    render json: result.to_h
  rescue Zip::Error
    render json: { error: "That file is not a zip archive." }, status: :unprocessable_entity
  rescue ArgumentError => e
    render json: { error: e.message }, status: :unprocessable_entity
  end
end
