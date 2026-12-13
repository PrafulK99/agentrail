// A scoring thread whose storage did not answer: the error a real thread
// raises when S3 times out reaches the main thread with its name kept and its
// class lost, as this one does.
const error = new Error('S3 did not answer');
error.name = 'BlobBackendError';
throw error;
