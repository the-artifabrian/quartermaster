import { type MealLabelSchema } from './meal-plan-validation.ts'
import { type RecipeMetadataDimension } from './recipe-metadata.ts'
import { type ShoppingHorizon } from './shopping-horizon.ts'

/**
 * What the sample Household holds, kept apart from the code that writes it
 * (sample-household.server.ts) so the content can grow without touching the
 * writes. Recipes are keyed by title: the Plan names them that way.
 */
export type SampleHouseholdContent = {
	recipes: SampleRecipe[]
	staples: string[]
	menus: SampleMenu[]
	plan: SampleMeal[]
	shopping: {
		/** Typed rows. Their names are things no sample Recipe uses. */
		manual: SampleShoppingRow[]
		/**
		 * Meals on this day of the week or earlier (0 is Monday) are already
		 * on Shopping when the sample Household opens. Later Meals stay off
		 * Shopping so From Plan immediately offers live selectable Meals.
		 */
		addThroughDay: number
		/**
		 * The shop for the start of the week is done: a Meal row is checked
		 * when every Meal it feeds falls on this day of the week or earlier
		 * (0 is Monday). A row a later Meal also needs stays unchecked.
		 */
		boughtThroughDay: number
	}
}

export type SampleRecipe = {
	title: string
	description: string
	activeTime: number
	totalTime: number
	yieldAmount: number
	yieldLabel: string
	classification: Partial<Record<RecipeMetadataDimension, string[]>>
	/** Lines as a cook types them, or a heading that groups the lines after it. */
	ingredients: Array<string | { heading: string }>
	steps: string[]
	notes?: string
	isFavorite?: boolean
	toTry?: boolean
	/**
	 * A file in the demo photo directory (see demo.server.ts). Only the demo
	 * template uploads it; the dev seed's own sample Household has no photos.
	 * A missing file leaves the template's Recipe without one.
	 */
	photo?: string
	/** What the photo shows. The page falls back to the title without it. */
	photoAlt?: string
}

/** A Menu with one unnamed section, its cards in order. */
export type SampleMenu = {
	title: string
	description?: string
	defaultGuestCount?: number
	cards: Array<
		| { recipe: string; multiplier?: string }
		| {
				text: string
				shoppingLines: Array<{ name: string; quantity?: string; unit?: string }>
		  }
	>
}

export type SampleMeal = {
	/** Days after the Monday the week starts on: 0 is Monday, 6 is Sunday. */
	day: number
	label: (typeof MealLabelSchema)['options'][number]
} & (
	| { recipes: string[] }
	| {
			menu: string
			/** Optional wall-clock serving time ("HH:MM"), stored in UTC for consistent display. */
			servingTime?: string
			/** Optional guest count override. */
			guestCount?: number
	  }
	| {
			text: string
			/** Optional wall-clock serving time ("HH:MM"), stored in UTC for consistent display. */
			servingTime?: string
			/** Optional guest count override. */
			guestCount?: number
	  }
)

export type SampleShoppingRow = {
	name: string
	quantity?: string
	unit?: string
	horizon: ShoppingHorizon
	checked?: boolean
}

export const SAMPLE_HOUSEHOLD: SampleHouseholdContent = {
	recipes: [
		{
			title: 'Lemon chicken traybake',
			isFavorite: true,
			photo: 'lemon-chicken-traybake.webp',
			photoAlt:
				'Golden roasted chicken thighs, halved potatoes, lemon wedges, and garlic cloves in a stoneware roasting dish',
			description:
				'Chicken thighs roasted on a bed of potatoes with lemon and whole garlic cloves. Most of the hour is oven time.',
			activeTime: 15,
			totalTime: 60,
			yieldAmount: 4,
			yieldLabel: 'servings',
			classification: { course: ['Main'], season: ['Year-round'] },
			ingredients: [
				'8 chicken thighs, skin on',
				'800 g small potatoes, halved',
				'2 lemons',
				'6 garlic cloves, unpeeled',
				'3 tbsp olive oil',
				'1 tsp dried oregano',
				'1 tsp salt',
				'black pepper',
			],
			steps: [
				'Heat the oven to 200°C.',
				'Put the potatoes and garlic in a large roasting tin. Toss them with half the oil, the salt and plenty of pepper.',
				'Sit the chicken on top, skin side up. Squeeze one lemon over it, cut the other into wedges and tuck them in between.',
				'Rub the rest of the oil and the oregano into the skin.',
				'Roast for 45 minutes, until the skin is crisp and the potatoes are golden. Squeeze the soft garlic out of its skins and stir it through.',
			],
		},
		{
			title: 'Chickpea and spinach curry',
			photo: 'chickpea-and-spinach-curry.webp',
			photoAlt:
				'Chickpea and spinach curry in a matte ceramic bowl beside a bowl of white rice',
			description:
				'A quick curry from the cupboard, with a bag of spinach stirred in at the end.',
			activeTime: 15,
			totalTime: 30,
			yieldAmount: 4,
			yieldLabel: 'servings',
			classification: {
				cuisine: ['Indian'],
				course: ['Main'],
				season: ['Year-round'],
			},
			ingredients: [
				'1 tbsp vegetable oil',
				'1 onion, finely chopped',
				'3 garlic cloves, grated',
				'1 tbsp ginger, grated',
				'2 tbsp curry paste',
				'400 g passata',
				'2 cans chickpeas, drained',
				'200 ml coconut milk',
				'150 g baby spinach',
				'1 tsp salt',
				'rice, to serve',
			],
			steps: [
				'Fry the onion in the oil over a medium heat for 8 minutes, until soft.',
				'Add the garlic, ginger and curry paste and cook for a minute more.',
				'Tip in the passata, chickpeas and coconut milk. Simmer for 10 minutes.',
				'Stir in the spinach a handful at a time until it wilts. Season with the salt and serve with rice.',
			],
			notes: 'Keeps for three days in the fridge and is better on the second.',
		},
		{
			title: 'Tomato and basil spaghetti',
			photo: 'tomato-and-basil-spaghetti.webp',
			photoAlt:
				'Spaghetti in tomato sauce with a few wilted green leaves, on a white plate',
			description:
				'Cherry tomatoes cooked down in garlicky oil until they burst. Ready in the time the pasta takes.',
			activeTime: 10,
			totalTime: 20,
			yieldAmount: 4,
			yieldLabel: 'servings',
			classification: {
				cuisine: ['Italian'],
				course: ['Main'],
				season: ['Summer'],
			},
			ingredients: [
				'400 g spaghetti',
				'4 tbsp olive oil',
				'3 garlic cloves, sliced',
				'500 g cherry tomatoes, halved',
				'1 pinch chilli flakes',
				'20 g basil',
				'40 g parmesan, grated',
			],
			steps: [
				'Cook the spaghetti in plenty of salted water.',
				'Meanwhile, warm the oil and garlic in a wide pan until the garlic just turns gold.',
				'Add the tomatoes and chilli and cook for 8 minutes, pressing a few with a spoon so they burst.',
				'Drain the pasta, keeping a cup of the water. Toss the pasta in the sauce with a splash of the water, then the basil.',
				'Serve with the parmesan.',
			],
		},
		{
			title: 'Greek salad',
			photo: 'greek-salad.webp',
			photoAlt:
				'Tomatoes, cucumber, red onion, green pepper, and olives topped with a slab of feta in a ceramic bowl',
			description: 'Tomato and cucumber salad with a slab of feta on top.',
			activeTime: 15,
			totalTime: 15,
			yieldAmount: 4,
			yieldLabel: 'servings',
			classification: {
				cuisine: ['Greek'],
				course: ['Side'],
				season: ['Summer'],
			},
			ingredients: [
				'4 tomatoes, cut into wedges',
				'1 cucumber, sliced',
				'1 red onion, thinly sliced',
				'1 green pepper, sliced',
				'100 g kalamata olives',
				'200 g feta',
				'3 tbsp olive oil',
				'1 tbsp red wine vinegar',
				'1 tsp dried oregano',
			],
			steps: [
				'Put the tomatoes, cucumber, onion, pepper and olives in a wide bowl.',
				'Whisk the oil and vinegar together and pour over.',
				'Lay the feta on top in one piece and scatter the oregano over it.',
			],
		},
		{
			title: 'Beef and broccoli stir-fry',
			photo: 'beef-and-broccoli-stir-fry.webp',
			photoAlt:
				'Strips of beef and broccoli florets in a glossy brown sauce, in a white bowl',
			description:
				'Thin strips of steak and broccoli in a glossy soy sauce. Have everything chopped before the pan goes on.',
			activeTime: 20,
			totalTime: 25,
			yieldAmount: 3,
			yieldLabel: 'servings',
			classification: {
				cuisine: ['Chinese'],
				course: ['Main'],
				season: ['Year-round'],
			},
			ingredients: [
				{ heading: 'Sauce' },
				'3 tbsp soy sauce',
				'1 tbsp oyster sauce',
				'1 tsp sugar',
				'1 tsp cornflour',
				{ heading: 'Stir-fry' },
				'400 g beef steak, thinly sliced',
				'1 head broccoli, cut into small florets',
				'2 tbsp vegetable oil',
				'2 garlic cloves, chopped',
				'1 tbsp ginger, grated',
				'4 spring onions, sliced',
				'rice, to serve',
			],
			steps: [
				'Mix the sauce ingredients with 4 tbsp water and set aside.',
				'Heat half the oil in a wok until it smokes. Fry the beef in two batches for a minute each, then lift it out.',
				'Add the rest of the oil and the broccoli with a splash of water. Cover and steam for 2 minutes.',
				'Add the garlic, ginger and spring onions and fry for 30 seconds.',
				'Put the beef back, pour in the sauce and toss until it thickens. Serve with rice.',
			],
		},
		{
			title: 'Black bean tacos',
			toTry: true,
			photo: 'black-bean-tacos.webp',
			photoAlt:
				'Three soft tortillas filled with black beans, avocado, feta, soured cream, and coriander with lime wedges',
			description:
				'Spiced black beans in warm tortillas, with avocado and feta on top.',
			activeTime: 20,
			totalTime: 20,
			yieldAmount: 8,
			yieldLabel: 'tacos',
			classification: {
				cuisine: ['Mexican'],
				course: ['Main'],
				season: ['Year-round'],
			},
			ingredients: [
				'2 tbsp vegetable oil',
				'1 red onion, chopped',
				'2 tsp ground cumin',
				'1 tsp smoked paprika',
				'2 cans black beans, drained',
				'1 lime',
				'8 small tortillas',
				'1 avocado',
				'100 g feta, crumbled',
				'4 tbsp soured cream',
				'1 bunch coriander',
			],
			steps: [
				'Fry the onion in the oil for 5 minutes. Add the cumin and paprika and cook for a minute.',
				'Add the beans and a splash of water. Mash about half of them and cook until thick. Squeeze in half the lime.',
				'Warm the tortillas in a dry pan.',
				'Fill each one with beans, sliced avocado, feta, soured cream and coriander. Serve the rest of the lime in wedges.',
			],
		},
		{
			title: 'Overnight oats',
			photo: 'overnight-oats.webp',
			photoAlt:
				'A small white pot of oats topped with raspberries and halved figs',
			description: 'Made the night before, eaten cold.',
			activeTime: 5,
			totalTime: 480,
			yieldAmount: 1,
			yieldLabel: 'serving',
			classification: { course: ['Breakfast'], season: ['Year-round'] },
			ingredients: [
				'80 g rolled oats',
				'150 ml milk',
				'50 g Greek yoghurt',
				'1 tbsp honey',
				'50 g raspberries',
			],
			steps: [
				'Stir the oats, milk and yoghurt together in a jar.',
				'Cover and leave in the fridge overnight.',
				'Top with the honey and raspberries in the morning.',
			],
		},
		{
			title: 'Banana bread',
			isFavorite: true,
			photo: 'banana-bread.webp',
			photoAlt:
				'Three slices of banana bread on a dark plate dusted with icing sugar',
			description: 'For the bananas nobody wants to eat.',
			activeTime: 15,
			totalTime: 85,
			yieldAmount: 1,
			yieldLabel: 'loaf',
			classification: { course: ['Dessert'], season: ['Year-round'] },
			ingredients: [
				'3 ripe bananas',
				'3 oz butter, melted',
				'1/2 cup light brown sugar',
				'1 egg',
				'1 tsp vanilla extract',
				'1 tsp bicarbonate of soda',
				'1 1/2 cups plain flour',
				'1 pinch salt',
			],
			steps: [
				'Heat the oven to 350°F and line a 2 lb loaf tin.',
				'Mash the bananas in a bowl. Stir in the butter, sugar, egg and vanilla.',
				'Fold in the bicarbonate of soda, flour and salt until no dry flour shows.',
				'Pour into the tin and bake for 55 to 60 minutes, until a skewer comes out clean.',
				'Leave to cool in the tin for 10 minutes before turning out.',
			],
		},
	],
	// The cupboard basics the Recipes use, so Shopping isn't asking for a
	// teaspoon of sugar. Lowercase, like the Staples the app suggests.
	staples: [
		'olive oil',
		'vegetable oil',
		'salt',
		'black pepper',
		'sugar',
		'plain flour',
		'cornflour',
		'honey',
		'soy sauce',
		'rice',
		'dried oregano',
		'ground cumin',
		'smoked paprika',
		'chilli flakes',
		'red wine vinegar',
	],
	menus: [
		{
			title: 'Friday taco night',
			description:
				'Tacos with a salad on the side, and something to pick at first.',
			defaultGuestCount: 6,
			cards: [
				{ recipe: 'Black bean tacos', multiplier: '1.5' },
				{ recipe: 'Greek salad' },
				{
					text: 'Tortilla chips and salsa',
					shoppingLines: [
						{ name: 'tortilla chips', quantity: '1', unit: 'bag' },
						{ name: 'salsa', quantity: '1', unit: 'jar' },
					],
				},
			],
		},
	],
	plan: [
		{ day: 0, label: 'breakfast', recipes: ['Overnight oats'] },
		{ day: 0, label: 'dinner', recipes: ['Lemon chicken traybake'] },
		{ day: 1, label: 'lunch', text: 'Leftover traybake' },
		{ day: 1, label: 'dinner', recipes: ['Beef and broccoli stir-fry'] },
		{ day: 2, label: 'breakfast', recipes: ['Overnight oats'] },
		{ day: 2, label: 'dinner', recipes: ['Tomato and basil spaghetti'] },
		{ day: 3, label: 'lunch', text: 'Leftover spaghetti' },
		{ day: 3, label: 'dinner', recipes: ['Chickpea and spinach curry'] },
		// The last three days' Recipe/Menu Meals stay off Shopping so
		// Shopping → From Plan immediately offers selectable Meals that merge
		// shared ingredients (red onion and feta) and omit Staples on every
		// weekday, including Saturday and Sunday. Every day ends with a
		// photo-bearing Dinner.
		{
			day: 4,
			label: 'dinner',
			menu: 'Friday taco night',
			servingTime: '19:00',
			guestCount: 6,
		},
		{ day: 5, label: 'breakfast', recipes: ['Banana bread'] },
		{ day: 5, label: 'lunch', text: 'Leftovers' },
		{ day: 5, label: 'dinner', recipes: ['Greek salad'] },
		// The taco night Menu's two Recipes together on Sunday, so even a
		// weekend visitor sees From Plan merge red onion and feta.
		{
			day: 6,
			label: 'dinner',
			recipes: ['Black bean tacos', 'Greek salad'],
		},
	],
	shopping: {
		manual: [
			{ name: 'coffee beans', horizon: 'next', checked: true },
			{ name: 'dish soap', horizon: 'next' },
			{ name: 'kitchen roll', quantity: '2', horizon: 'later' },
		],
		// Monday to Thursday are on Shopping already; Friday to Sunday stay off
		// so From Plan offers live selectable Meals on every weekday.
		addThroughDay: 3,
		// Rows that only serve Monday to Wednesday are checked as bought;
		// rows Thursday's curry needs (including shared garlic and ginger)
		// stay unchecked so Next shop opens with items to buy. On Friday to
		// Sunday, Thursday's curry rows remain unchecked even though Thursday
		// is marked cooked, keeping Shopping the same on every weekday.
		boughtThroughDay: 2,
	},
}
