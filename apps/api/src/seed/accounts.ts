/**
 * Fictional public demo logins. These are not real people or phone numbers.
 * The API treats every phone in this file as a read-only visitor.
 * Recovery codes exist so the seed can create the accounts. They are not published.
 */
export const DEMO_PASSWORD = 'DemoPass!123';

export const DEMO = {
  nobanno: {
    ownerPhone: '+8801700000001',
    ownerName: 'Amina Rahman',
    businessName: 'Nobanno Fashion House',
    city: 'Dhaka',
    address: 'House 12, Road 4, Dhanmondi',
    phone: '01700-000001',
    recoveryCode: 'DEMO-NOBO-0001',
    manager: { phone: '+8801700000002', name: 'Nusrat Jahan', role: 'MANAGER' as const },
    staff: { phone: '+8801700000003', name: 'Karim Uddin', role: 'STAFF' as const },
  },
  rangdhanu: {
    ownerPhone: '+8801800000001',
    ownerName: 'Farhana Akter',
    businessName: 'Rangdhanu Boutique',
    city: 'Chattogram',
    address: 'GEC Circle, Chattogram',
    phone: '01800-000001',
    recoveryCode: 'DEMO-RANG-0001',
    accountant: { phone: '+8801800000002', name: 'Imran Hossain', role: 'ACCOUNTANT' as const },
  },
  bothShops: { phone: '+8801900000001', name: 'Shop Helper', role: 'STAFF' as const },
};
