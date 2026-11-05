require "test_helper"

class ApiDocsTest < ActiveSupport::TestCase
  test "every /api/v1 route has a description" do
    assert_empty ApiDocs.missing_descriptions, "add these to config/api_docs.yml"
  end

  test "every description belongs to a route" do
    assert_empty ApiDocs.unused_descriptions, "remove these from config/api_docs.yml"
  end
end
