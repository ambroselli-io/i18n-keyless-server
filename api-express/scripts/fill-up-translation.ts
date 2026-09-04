import prisma from '~/prisma';

const translations = [
  {
    fr: 'Yoga - Pilates',
    en: 'Yoga - Pilates',
  },
];

export async function fillUpTranslation() {
  for (const translation of translations) {
    try {
      const existing = await prisma.translationsPrimaryFrench.findFirst({
        where: {
          fr: translation.fr,
          api_key: 'test',
        },
      });
      if (!existing) {
        console.log('Error', translation.fr);
      } else {
        await prisma.translationsPrimaryFrench.update({
          where: {
            id: existing.id,
          },
          data: {
            en: translation.en,
          },
        });
      }
    } catch (error) {
      console.error(error);
    }
  }
}
