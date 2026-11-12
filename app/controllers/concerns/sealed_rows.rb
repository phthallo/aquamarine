# Lets a device keep its own index of what encrypted rows link: `stamps`
# lists every encrypted row's id and updated_at, and `ids` reads only the
# rows the device has not opened since they last changed.
module SealedRows
  BATCH = 100
  MAX_STAMPS = 20_000

  private

  def sealed_stamps(scope)
    scope.where.not(ciphertext: [ nil, "" ]).order(:id).limit(MAX_STAMPS).pluck(:id, :updated_at)
      .map { |id, at| { id: id, updated_at: at.utc.iso8601(6) } }
  end

  def listed_ids
    params[:ids].to_s.split(",").select { _1.match?(Api::V1::ExtensionRecordsController::UUID) }.first(BATCH)
  end
end
