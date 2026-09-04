import prisma from '~/prisma';

export async function getAllTranslations() {
  try {
    console.log('Getting all translations');
    const translations = await prisma.translationsPrimaryFrench.findMany();
    console.log({ translations });
  } catch (error) {
    console.error(error);
  }
}
