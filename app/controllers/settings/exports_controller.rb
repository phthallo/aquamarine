class Settings::ExportsController < Settings::BaseController
  def show
    respond_to do |format|
      format.html
      format.json do
        send_data JSON.pretty_generate(Export.new(Current.account).to_h),
          filename: "aquamarine-#{Current.account.name.parameterize}-#{Time.zone.today}.json", type: "application/json"
      end
    end
  end
end
