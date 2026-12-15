class GeminiError extends Error {
  constructor(code, status, providerReason = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.providerReason = providerReason;
  }
}

module.exports = { GeminiError };
