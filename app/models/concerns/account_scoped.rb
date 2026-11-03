module AccountScoped
  extend ActiveSupport::Concern

  included do
    belongs_to :account
    before_validation :set_account_from_current, on: :create
    validate :associations_share_account
  end

  private

  def set_account_from_current
    self.account ||= Current.account
  end

  # Every belongs_to that points at an account-scoped record must stay inside
  # the same account. Validated on every save, not only create.
  def associations_share_account
    self.class.reflect_on_all_associations(:belongs_to).each do |assoc|
      next if assoc.name == :account || assoc.polymorphic?
      related = public_send(assoc.name)
      next unless related.respond_to?(:account_id)
      errors.add(assoc.name, "belongs to another account") if related.account_id != account_id
    end
  end
end
