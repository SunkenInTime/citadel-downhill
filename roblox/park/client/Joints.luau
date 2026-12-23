-- Where the modelled pieces meet, in metres: x right, y up, z back (forward is -z). From the kits in art/kits.
return {
	mother = {
		neck = { 0, 0.5, -2.75 }, neckStep = { 1.4, 1.274, 1.162, 1.064 }, neckScale = { 1, 0.91, 0.83, 0.76 }, jaw = { 0, -0.462, -0.385 },
		wingR = { 1.15, 1.2, -1.45 }, wingL = { -1.15, 1.2, -1.45 }, wristR = { 5.3, 0.1, -0.55 }, wristL = { -5.3, 0.1, -0.55 },
		tail = { 0, 0.15, 2.95 }, tailStep = { 1.7, 1.428, 1.19, 0.986, 0.816 }, tailScale = { 1, 0.84, 0.7, 0.58, 0.48 },
		legR = { 1.0, -0.2, 1.75 }, legL = { -1.0, -0.2, 1.75 }, armR = { 1.25, -0.65, -1.95 }, armL = { -1.25, -0.65, -1.95 },
	},
	babies = {
		{ head = { 0, 0.325, -0.03 }, wingR = { 0.125, 0.285, 0.1 }, wingL = { -0.125, 0.285, 0.1 } },
		{ head = { 0, 0.335, -0.03 }, wingR = { 0.115, 0.3, 0.1 }, wingL = { -0.115, 0.3, 0.1 } },
		{ head = { 0, 0.27, -0.15 }, wingR = { 0.15, 0.3, 0.03 }, wingL = { -0.15, 0.3, 0.03 } },
		{ head = { 0, 0.335, -0.03 }, wingR = { 0.085, 0.3, 0.09 }, wingL = { -0.085, 0.3, 0.09 } },
	},
}
