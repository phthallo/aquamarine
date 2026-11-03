class Settings::ImportsController < Settings::BaseController
  def show; end

  def create
    upload = params[:vault]
    files = Array(params[:notes]).reject(&:blank?)
    import = VaultImport.new(Current.account)
    result = if upload.present?
      import.import_zip(upload.tempfile)
    elsif files.any?
      import.import_files(files)
    end
    if result
      redirect_to account_pages_path(Current.account), notice: import_notice(result)
    else
      redirect_to account_settings_import_path(Current.account), alert: "Choose a vault zip or some .md files."
    end
  rescue Zip::Error, ArgumentError => e
    redirect_to account_settings_import_path(Current.account), alert: e.is_a?(Zip::Error) ? "That file is not a zip archive." : e.message
  end

  private

  def import_notice(result)
    parts = []
    parts << "#{result.created} #{"page".pluralize(result.created)} added" if result.created.positive?
    parts << "#{result.updated} updated" if result.updated.positive?
    parts << "#{result.skipped} skipped as too large" if result.skipped.positive?
    parts.empty? ? "No Markdown notes found." : "#{parts.join(", ")}."
  end
end
