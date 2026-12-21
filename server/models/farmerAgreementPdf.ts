import mongoose from 'mongoose';

// Binary agreement bytes are deliberately separate from farmer/profile/audit responses.
const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, required: true }, // agreement subdocument ID
  farmerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  pdf: { type: Buffer, required: true, select: false },
  sizeBytes: { type: Number, required: true },
}, { timestamps: true, collection: 'farmeragreementpdfs', autoIndex: false });
export const FarmerAgreementPdf = mongoose.models['FarmerAgreementPdf'] ?? mongoose.model('FarmerAgreementPdf', schema);
