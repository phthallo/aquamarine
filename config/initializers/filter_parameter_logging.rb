# Be sure to restart your server when you modify this file.

# Configure parameters to be partially matched (e.g. passw matches password) and filtered from the log file.
# Use this to limit dissemination of sensitive information.
# See the ActiveSupport::ParameterFilter documentation for supported notations and behaviors.
Rails.application.config.filter_parameters += [
  :passw, :email, :secret, :token, :_key, :crypt, :salt, :certificate, :otp, :ssn, :cvv, :cvc, :authorization,
  # Extension record contents (REST `data`, MCP tool `arguments`), which may
  # belong to an end-to-end encrypted collection.
  /\Adata\z/, /\Aarguments\z/,
  # What people write: note and task text, event details, AI prompts and
  # selections, and one-time sign-in codes.
  /\A(title|body|notes|text|prompt|location|meeting_url|selection|code)\z/,
  # A key-carrying token under any parameter name, including in the request
  # line's query string.
  ->(_key, value) { value.replace("[FILTERED]") if value.is_a?(String) && value.include?("aqm_") && !value.frozen? }
]
