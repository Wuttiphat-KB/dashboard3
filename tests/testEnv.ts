// Imported first by tests whose route modules read MONGO_URI when they load.
process.env.MONGO_URI ??= 'mongodb://localhost:27017/users-test';
