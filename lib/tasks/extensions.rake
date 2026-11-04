namespace :extensions do
  desc "Write docs/extensions/api.md from the client API spec, the scopes and the MCP tools"
  task docs: :environment do
    ExtensionDocs::PATH.dirname.mkpath
    ExtensionDocs::PATH.write(ExtensionDocs.render)
    puts "wrote #{ExtensionDocs::PATH.relative_path_from(Rails.root)}"
  end
end
