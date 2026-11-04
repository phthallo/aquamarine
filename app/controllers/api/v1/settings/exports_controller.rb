class Api::V1::Settings::ExportsController < Api::V1::BaseController
  # JSON of the whole workspace, or `?format=zip` for the pages as an
  # Obsidian vault: the same two files the web settings offer.
  def show
    if request.format.zip?
      send_data VaultExport.new(account).to_zip,
        filename: "#{account.name.parameterize}-notes-#{Time.zone.today}.zip", type: "application/zip"
    else
      send_data JSON.pretty_generate(Export.new(account).to_h),
        filename: "aquamarine-#{account.name.parameterize}-#{Time.zone.today}.json", type: "application/json"
    end
  end
end
