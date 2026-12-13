# Mail an attempt's agent read

Each fixture is an attempt's stored stream, cut to the `read_mail` answer
and the agent's tool input. Products, addresses and ids are synthetic.

- `larderReset`: Larder Kitchen's reset-password mail and the agent's
  `report` input. A stored record had masked the word "password"/"Password"
  (8 `#`s) everywhere, the defect this fixture tests; here those words are
  as written. The reset link's token stays masked.
- `agentrailCode`: a sign-in code mail from Agentrail's own product, and the
  agent typing the code. The code is the made-up `730514`.
