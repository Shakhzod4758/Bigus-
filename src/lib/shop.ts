// Shop catalogue, shared by the patient page (display) and the server (the
// server is what actually checks the price and the patient's balance).
export interface ShopItem { id: string; nameKey: string; price: number; img: string; tier?: string; }

// Several rewards share a name and differ only in value; the tier tells them apart
// (for the patient and for the doctor handing the reward over).
export const itemLabel = (item: { nameKey: string; tier?: string }, t: (k: any) => string) => t(item.nameKey) + (item.tier ? ` · ${item.tier}` : '');
export const tierOf = (itemId: string) => SHOP_ITEMS.find(i => i.id === itemId)?.tier;

export const SHOP_ITEMS: ShopItem[] = [
  { id: '2', nameKey: 'notebook', price: 2500, img: '/shop/notebook.jpg' },
  { id: '3', nameKey: 'cap', price: 5000, img: '/shop/cap.jpg' },
  { id: '4', nameKey: 'tshirt', price: 12000, img: '/shop/tshirt.jpg' },
  { id: '5', nameKey: 'polyclinicDiscount', price: 25000, img: '/shop/poly1.jpg', tier: 'Standart' },
  { id: '6', nameKey: 'polyclinicDiscount', price: 30000, img: '/shop/poly2.jpg', tier: 'Plus' },
  { id: '7', nameKey: 'sanatoriumVoucher', price: 50000, img: '/shop/sana1.jpg', tier: 'Standart' },
  { id: '8', nameKey: 'sanatoriumVoucher', price: 60000, img: '/shop/sana2.jpg', tier: 'Plus' },
  { id: '9', nameKey: 'sanatoriumVoucher', price: 70000, img: '/shop/sana3.jpg', tier: 'Premium' },
];

// Daily caps for non-medication rewards (enforced on the server).
export const REWARD_LIMITS = {
  gamesPerDay: 100,
  walkGiftsPerDay: 3,
  walkGiftMax: 25,
  walkComplete: 30,
  videoQuiz: 50,
  newsQuizPerCorrect: 5,
};
