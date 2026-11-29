const publicPledges = {
  read: true,
  create: true,
  update: false,
  delete: false,
  writableFields: ["text"],
};
const adminPledges = { ...publicPledges, delete: true };

export const schemas = [
  {
    name: "items",
    columns: [
      {
        name: "text",
        storage: "text",
        interpretation: "plain",
        required: true,
        maxLength: 240,
      },
    ],
    permissions: {
      "*": publicPledges,
      viewer: publicPledges,
      member: publicPledges,
      admin: adminPledges,
    },
  },
];
