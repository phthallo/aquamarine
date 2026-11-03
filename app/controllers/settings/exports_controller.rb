class Settings::ExportsController < Settings::BaseController
  def show
    respond_to do |format|
      format.html
      format.json do
        send_data JSON.pretty_generate(Export.new(Current.account).to_h),
          filename: "aquamarine-#{Current.account.name.parameterize}-#{Time.zone.today}.json", type: "application/json"
      end
      format.zip do
        send_data VaultExport.new(Current.account).to_zip,
          filename: "#{Current.account.name.parameterize}-notes-#{Time.zone.today}.zip", type: "application/zip"
      end
    end
  end
end
