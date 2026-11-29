const publicPledges = { read: true, create: true, update: false, delete: true, writableFields: ['text'] };

export const schemas = [
  {
    name: 'items',
    columns: [{ name: 'text', storage: 'text', interpretation: 'plain', required: true, maxLength: 240 }],
    permissions: { '*': publicPledges, viewer: publicPledges, member: publicPledges, admin: publicPledges },
  },
];
