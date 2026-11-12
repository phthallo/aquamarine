require "test_helper"

class ExtensionDocsTest < ActiveSupport::TestCase
  test "the reference is current" do
    assert_equal ExtensionDocs.render, ExtensionDocs::PATH.read, "run bin/rails extensions:docs"
  end

  test "the client spec names the server's scopes" do
    spec = ExtensionDocs.spec
    assert_equal ApiScope::ALL.sort, spec["scopes"].sort
    spec["methods"].each do |method|
      assert method["scope"].nil? || ApiScope::ALL.include?(method["scope"]), method["name"]
    end
  end
end
