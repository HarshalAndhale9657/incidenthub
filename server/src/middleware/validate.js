const AppError = require('../utils/AppError');

/**
 * Validates req.body / req.query / req.params against a zod schema.
 * Parsed body replaces req.body; parsed query is exposed as req.validatedQuery
 * (req.query is read-only in Express 5).
 */
const validate = (schema, source = 'body') => (req, _res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) {
    throw new AppError(
      400,
      'Validation failed',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  if (source === 'query') req.validatedQuery = result.data;
  else req[source] = result.data;
  next();
};

module.exports = validate;
