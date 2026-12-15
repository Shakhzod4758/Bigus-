// Accounts of the DEMO database (server/seed-demo.ts). They are public on purpose:
// the demo site shows them to visitors and judges. The clinic's real database never has them.
export const DEMO_ADMIN = { email: 'demo@bigus.uz', password: 'Demo2026' };
export const DEMO_DOCTOR = { email: 'shifokor@bigus.uz', password: 'Shifokor2026', name: 'Dr. Nodira Rahimova' };
export const DEMO_PATIENT = { lastName: 'Karimov', firstName: 'Aziz', fatherName: 'Botirovich', birthDate: '1980-01-15', pin: '123456' };

// Each "try as a patient" click gets its own copy of the demo patient, so every visitor
// sees today's doses still to take. Copies are removed after this many hours.
export const DEMO_COPY_HOURS = 6;
