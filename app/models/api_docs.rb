# The REST reference on /docs/api: every /api/v1 route with the scope
# ApiScope requires and its description from config/api_docs.yml.
module ApiDocs
  DESCRIPTIONS = Rails.root.join("config/api_docs.yml")
  PREFIX = "/api/v1".freeze
  VERB_ORDER = %w[GET POST PUT PATCH DELETE].freeze

  Endpoint = Data.define(:verbs, :path, :controller, :action, :description, :scope)

  module_function

  def descriptions
    YAML.load_file(DESCRIPTIONS)
  end

  # [verb, path, controller under api/v1, action] for every /api/v1 route.
  def routes
    Rails.application.routes.routes.filter_map do |route|
      path = route.path.spec.to_s.delete_suffix("(.:format)")
      next unless path.start_with?("#{PREFIX}/")
      [ route.verb, path, route.defaults[:controller].delete_prefix("api/v1/"), route.defaults[:action] ]
    end
  end

  def description_for(text, verb, controller, action)
    text["#{verb} #{controller}##{action}"] || text["#{controller}##{action}"]
  end

  # Routes whose verb, path and description match become one entry, so
  # PATCH and PUT on the same update share a row.
  def endpoints
    text = descriptions
    routes.group_by { |verb, path, controller, action| [ path, controller, action, description_for(text, verb, controller, action) ] }
      .map do |(path, controller, action, description), list|
        verbs = list.map(&:first).sort_by { VERB_ORDER.index(_1) || VERB_ORDER.size }
        Endpoint.new(verbs: verbs, path: path.delete_prefix(PREFIX), controller: controller, action: action,
          description: description, scope: scope_for(controller, read: verbs.first == "GET"))
      end
  end

  # Endpoints grouped by controller, in route order.
  def sections
    endpoints.group_by(&:controller)
  end

  # Scope names, :any_read, :none, or :full when scoped tokens are refused.
  def scope_for(controller, read:)
    required = ApiScope.required("api/v1/#{controller}", read: read)
    return :full if required.nil?
    return :any_read if required.equal?(ApiScope::ANY_READ)
    required.empty? ? :none : required
  end

  def missing_descriptions
    text = descriptions
    routes.reject { |verb, _, controller, action| description_for(text, verb, controller, action) }
      .map { |verb, path, controller, action| "#{verb} #{path} (#{controller}##{action})" }
  end

  def unused_descriptions
    used = routes.flat_map { |verb, _, controller, action| [ "#{verb} #{controller}##{action}", "#{controller}##{action}" ] }
    descriptions.keys - used
  end
end
